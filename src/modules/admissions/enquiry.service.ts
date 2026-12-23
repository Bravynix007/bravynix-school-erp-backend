import { HttpStatus, Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { authorIdsOf } from '../../common/http/author-stamps.js';
import { changedColumns } from '../../common/http/changed-columns.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import { requireVersion } from '../../common/http/require-version.js';
import { newId } from '../../common/ids/ids.js';
import { pageMeta, pageOffset, parseSort } from '../../common/pagination/pagination.js';
import { Clock } from '../../common/time/clock.js';
import { fieldError } from '../../common/validation/field-error.js';
import { AuditService, type AuditValues } from '../../platform/audit/index.js';
import {
  DatabaseService,
  insertStamp,
  updateStamp,
  type Tx,
} from '../../platform/database/index.js';
import { GrantDirectory, PersonDirectory } from '../../platform/identity/index.js';
import { NumberSequenceService, academicYearLabel } from '../../platform/numbering/index.js';
import { ScopeService } from '../../platform/tenancy/index.js';
import type {
  CreateEnquiryDto,
  FollowUpDto,
  ListEnquiriesQueryDto,
  UpdateEnquiryDto,
} from './enquiry.dto.js';
import {
  ENQUIRY_SORT_FIELDS,
  EnquiryRepository,
  type EnquiryChanges,
  type EnquiryRow,
  type EnquiryView,
} from './enquiry.repository.js';
import {
  enquiryCard,
  enquiryResource,
  type AdmissionsSplit,
  type EnquiryOverview,
  type EnquiryResource,
} from './enquiry.resource.js';
import {
  EnquiryStatus,
  followUpDateFor,
  OPEN_STATUSES,
  requireNotConverted,
} from './enquiry.rules.js';

/** How many enquiries each list of the home screen shows (API design 10.27). */
const HOME_ENQUIRIES = 3;

/** What the audit log keeps of an enquiry: what changes, never more of the family than the screen shows. */
function auditView(row: EnquiryRow): AuditValues {
  return {
    enquiryNo: row.enquiry_no,
    academicYearId: row.academic_year_id,
    classId: row.admission_for_class_id,
    enquiryStatus: row.enquiry_status,
    followUpDate: row.follow_up_date,
    assignedStaffMemberId: row.assigned_staff_member_id,
    convertedStudentId: row.converted_student_id,
    status: row.status,
  };
}

/** The STU-02 body an admitted enquiry pre-fills (API design 10.29). */
export interface StudentDraft {
  fromEnquiryId: string;
  institutionId: string;
  firstName: string;
  lastName: string | null;
  gender: number | null;
  dateOfBirth: string | null;
  mobile: { countryCode: string; number: string };
  contactEmail: string;
  address: { line1: string } | null;
  enrolment: { academicYearId: string; classId: string; sectionId: null; rollNumber: null };
  guardians: DraftGuardian[];
}

interface DraftGuardian {
  firstName: string;
  lastName: null;
  relation: number;
  phone: { countryCode: string; number: string } | null;
  email: string | null;
  occupation: string | null;
  isPrimary: boolean;
  isEmergencyContact: boolean;
}

/**
 * ADM-01 to ADM-07 (API design 10.29, PRD 7.13): the enquiries of prospective students. An Owner or Admin sees and
 * changes every enquiry of their Institutions; a Teacher or Staff member sees only the ones assigned to them and may
 * record a follow-up on them (the database holds the same line, so a path that skips the service shows them nothing
 * else). An enquiry that has become a student is settled.
 */
@Injectable()
export class EnquiryService {
  constructor(
    private readonly database: DatabaseService,
    private readonly enquiries: EnquiryRepository,
    private readonly scopes: ScopeService,
    private readonly people: PersonDirectory,
    private readonly grants: GrantDirectory,
    private readonly numbers: NumberSequenceService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** ADM-01: a page of the enquiries the caller may read; naming an Institution narrows it (404 when not theirs). */
  async list(
    principal: Principal,
    query: ListEnquiriesQueryDto,
  ): Promise<ApiResult<EnquiryResource[]>> {
    const scope = await this.scopes.forPrincipal(principal);
    if (scope.societyId === null) throw AppException.forbidden();
    const institutionIds = query.institutionId
      ? [(await this.scopes.requireInstitution(principal, query.institutionId)).institutionId]
      : (scope.tenant.institutionIds ?? []);
    const sort = parseSort(query.sort, ENQUIRY_SORT_FIELDS, [
      { field: 'createdAt', direction: 'desc' },
    ]);
    const { rows, total } = await this.database.transaction(scope.tenant, (tx) =>
      this.enquiries.page(
        tx,
        {
          institutionIds,
          academicYearId: query.academicYearId,
          statuses: query.enquiryStatus,
          q: query.q,
        },
        sort,
        query.limit,
        pageOffset(query.page, query.limit),
      ),
    );
    const people = await this.people.describe(authorIdsOf(rows));
    return ApiResult.list(
      rows.map((row) => enquiryResource(row, people)),
      pageMeta(query.page, query.limit, total),
    );
  }

  /**
   * HOME-01 (API design 10.27): what an Owner or an Admin sees of the admissions of one Institution on the home screen: how
   * many enquiries are open (status 1 to 4), the 3 whose follow-up is due or overdue (the oldest date first), and the 3
   * made last. 404 for an Institution the caller does not reach.
   */
  async overview(principal: Principal, institutionId: string): Promise<EnquiryOverview> {
    const context = await this.scopes.requireInstitution(principal, institutionId);
    const today = this.clock.todayIst();
    const open = { institutionIds: [institutionId], statuses: OPEN_STATUSES };
    const { pending, due, recent } = await this.database.transaction(
      context.tenant,
      async (tx) => ({
        pending: await this.enquiries.page(tx, open, [], 1, 0),
        due: await this.enquiries.page(
          tx,
          { ...open, followUpBy: today },
          [{ field: 'followUpDate', direction: 'asc' }],
          HOME_ENQUIRIES,
          0,
        ),
        recent: await this.enquiries.page(
          tx,
          { institutionIds: [institutionId] },
          [{ field: 'createdAt', direction: 'desc' }],
          HOME_ENQUIRIES,
          0,
        ),
      }),
    );
    return {
      pendingCount: pending.total,
      actionRequired: due.rows.map(enquiryCard),
      recent: recent.rows.map(enquiryCard),
    };
  }

  /**
   * HOME-01: how many enquiries are new, how many have visited and how many open follow-ups are due today or earlier
   * (any year). 404 for an Institution the caller does not reach.
   */
  async split(principal: Principal, institutionId: string): Promise<AdmissionsSplit> {
    const context = await this.scopes.requireInstitution(principal, institutionId);
    const today = this.clock.todayIst();
    const here = { institutionIds: [institutionId] };
    const [newEnquiries, visited, due] = await this.database.transaction(context.tenant, (tx) =>
      Promise.all([
        this.enquiries.page(tx, { ...here, statuses: [EnquiryStatus.New] }, [], 1, 0),
        this.enquiries.page(tx, { ...here, statuses: [EnquiryStatus.Visited] }, [], 1, 0),
        this.enquiries.page(tx, { ...here, statuses: OPEN_STATUSES, followUpBy: today }, [], 1, 0),
      ]),
    );
    return {
      newEnquiries: newEnquiries.total,
      visited: visited.total,
      followUpsDue: due.total,
    };
  }

  /** ADM-03: one enquiry; 404 for one that is gone, in another Institution, or not assigned to a Teacher or Staff member. */
  async get(principal: Principal, id: string): Promise<EnquiryResource> {
    const scope = await this.scopes.forPrincipal(principal);
    if (scope.societyId === null) throw AppException.forbidden();
    const row = await this.database.transaction(scope.tenant, (tx) => this.enquiries.get(tx, id));
    if (!row) throw AppException.notFound();
    return this.resource(row);
  }

  /**
   * ADM-02: quick add or full enquiry, always New. The academic year is the Institution's current one unless named;
   * the number comes from the Institution's counter for that year.
   */
  async create(principal: Principal, body: CreateEnquiryDto): Promise<EnquiryResource> {
    const context = await this.scopes.requireInstitution(principal, body.institutionId);
    const today = this.clock.todayIst();
    const followUp = followUpDateFor(EnquiryStatus.New, body.followUpDate, null, today);
    const created = await this.database.transaction(context.tenant, async (tx) => {
      const year = await this.requireYear(tx, context.institutionId, body.academicYearId);
      await this.requireClass(tx, context.institutionId, body.classId);
      if (body.assignedStaffMemberId) {
        await this.requireStaff(
          tx,
          context.societyId,
          context.institutionId,
          body.assignedStaffMemberId,
        );
      }
      const enquiryNo = await this.numbers.nextAdmissionEnquiry(tx, {
        societyId: context.societyId,
        institutionId: context.institutionId,
        yearLabel: academicYearLabel(year.start_date, year.end_date),
      });
      const row = await this.enquiries.insert(tx, {
        id: newId(),
        society_id: context.societyId,
        institution_id: context.institutionId,
        academic_year_id: year.id,
        enquiry_no: enquiryNo,
        student_first_name: body.studentFirstName,
        student_last_name: body.studentLastName ?? null,
        admission_for_class_id: body.classId,
        student_country_code: body.studentPhone.countryCode,
        student_phone: body.studentPhone.number,
        email: body.email.toLowerCase(),
        gender: body.gender ?? null,
        date_of_birth: body.dateOfBirth ?? null,
        father_name: body.fatherName ?? null,
        mother_name: body.motherName ?? null,
        father_phone: body.fatherPhone ?? null,
        mother_phone: body.motherPhone ?? null,
        alternate_contact_number: body.alternateContactNumber ?? null,
        father_occupation: body.fatherOccupation ?? null,
        mother_occupation: body.motherOccupation ?? null,
        residential_address: body.residentialAddress ?? null,
        previous_school_name: body.previousSchoolName ?? null,
        enquiry_source: body.enquirySource ?? null,
        enquiry_source_detail: body.enquirySourceDetail ?? null,
        follow_up_date: followUp,
        remarks: body.remarks ?? null,
        assigned_staff_member_id: body.assignedStaffMemberId ?? null,
        ...insertStamp(principal.personId),
      });
      await this.record(tx, 'admission_enquiry.created', row, { after: auditView(row) });
      return (await this.enquiries.get(tx, row.id))!;
    });
    return this.resource(created);
  }

  /**
   * ADM-04: `version` first, then the change. A field left out stays, `null` clears an optional one, and a request
   * that changes nothing writes nothing. The status and follow-up date follow the rules of ADM-05.
   */
  async update(principal: Principal, id: string, body: UpdateEnquiryDto): Promise<EnquiryResource> {
    const scope = await this.scopes.forPrincipal(principal);
    if (scope.societyId === null) throw AppException.forbidden();
    const today = this.clock.todayIst();
    const result = await this.database.transaction(scope.tenant, async (tx) => {
      const current = await this.activeRow(tx, id);
      requireVersion(current, body.version);
      requireNotConverted(current);
      const status = body.enquiryStatus ?? current.enquiry_status;
      const wanted: EnquiryChanges = {
        academic_year_id: body.academicYearId,
        student_first_name: body.studentFirstName,
        student_last_name: body.studentLastName,
        admission_for_class_id: body.classId,
        student_country_code: body.studentPhone?.countryCode,
        student_phone: body.studentPhone?.number,
        email: body.email?.toLowerCase(),
        gender: body.gender,
        date_of_birth: body.dateOfBirth,
        father_name: body.fatherName,
        mother_name: body.motherName,
        father_phone: body.fatherPhone,
        mother_phone: body.motherPhone,
        alternate_contact_number: body.alternateContactNumber,
        father_occupation: body.fatherOccupation,
        mother_occupation: body.motherOccupation,
        residential_address: body.residentialAddress,
        previous_school_name: body.previousSchoolName,
        enquiry_source: body.enquirySource,
        enquiry_source_detail: body.enquirySourceDetail,
        enquiry_status: body.enquiryStatus,
        follow_up_date:
          body.enquiryStatus === undefined && body.followUpDate === undefined
            ? undefined
            : followUpDateFor(status, body.followUpDate, current.follow_up_date, today),
        remarks: body.remarks,
        assigned_staff_member_id: body.assignedStaffMemberId,
      };
      const changes = changedColumns(current, wanted);
      if (Object.keys(changes).length === 0) return (await this.enquiries.get(tx, id))!;
      if (changes.academic_year_id !== undefined) {
        await this.requireYear(tx, current.institution_id, changes.academic_year_id);
      }
      if (changes.admission_for_class_id !== undefined) {
        await this.requireClass(tx, current.institution_id, changes.admission_for_class_id);
      }
      if (changes.assigned_staff_member_id) {
        await this.requireStaff(
          tx,
          current.society_id,
          current.institution_id,
          changes.assigned_staff_member_id,
        );
      }
      const updated = await this.enquiries.update(tx, id, {
        ...changes,
        ...updateStamp(principal.personId),
      });
      await this.record(tx, 'admission_enquiry.updated', updated, {
        before: auditView(current),
        after: auditView(updated),
      });
      return (await this.enquiries.get(tx, id))!;
    });
    return this.resource(result);
  }

  /**
   * ADM-05: records the status, the follow-up date and the remarks. The date must be today or later while the status
   * is 1 to 4; 6 and 7 clear it. A Teacher or Staff member may do it for an enquiry assigned to them (404 for any other).
   * Remarks left out stay; `null` clears them.
   */
  async followUp(principal: Principal, id: string, body: FollowUpDto): Promise<EnquiryResource> {
    const scope = await this.scopes.forPrincipal(principal);
    if (scope.societyId === null) throw AppException.forbidden();
    const today = this.clock.todayIst();
    const result = await this.database.transaction(scope.tenant, async (tx) => {
      const current = await this.activeRow(tx, id);
      requireVersion(current, body.version);
      requireNotConverted(current);
      const changes = changedColumns(current, {
        enquiry_status: body.enquiryStatus,
        follow_up_date: followUpDateFor(
          body.enquiryStatus,
          body.followUpDate,
          current.follow_up_date,
          today,
        ),
        remarks: body.remarks,
      });
      if (Object.keys(changes).length === 0) return (await this.enquiries.get(tx, id))!;
      const updated = await this.enquiries.update(tx, id, {
        ...changes,
        ...updateStamp(principal.personId),
      });
      await this.record(tx, 'admission_enquiry.follow_up', updated, {
        before: auditView(current),
        after: auditView(updated),
      });
      return (await this.enquiries.get(tx, id))!;
    });
    return this.resource(result);
  }

  /** ADM-06: deactivates; nothing is deleted. A converted enquiry stays, as the record of where the student came from (409). */
  async deactivate(principal: Principal, id: string): Promise<{ id: string; status: 0 }> {
    const scope = await this.scopes.forPrincipal(principal);
    if (scope.societyId === null) throw AppException.forbidden();
    await this.database.transaction(scope.tenant, async (tx) => {
      const current = await this.activeRow(tx, id);
      requireNotConverted(current);
      const updated = await this.enquiries.update(tx, id, {
        status: 0,
        ...updateStamp(principal.personId),
      });
      await this.record(tx, 'admission_enquiry.deactivated', updated, {
        before: auditView(current),
        after: auditView(updated),
      });
    });
    return { id, status: 0 };
  }

  /**
   * ADM-07: the STU-02 body an Admitted enquiry pre-fills (422 `ENQUIRY_NOT_ADMITTED`, 409 `ENQUIRY_ALREADY_CONVERTED`).
   * The section and roll number are for the admin to choose. The father and the mother become guardians, the first of them
   * the primary one, and the enquiry's email is the primary guardian's login.
   */
  async studentDraft(principal: Principal, id: string): Promise<StudentDraft> {
    const scope = await this.scopes.forPrincipal(principal);
    if (scope.societyId === null) throw AppException.forbidden();
    const row = await this.database.transaction(scope.tenant, async (tx) => this.activeRow(tx, id));
    requireNotConverted(row);
    if (row.enquiry_status !== EnquiryStatus.Admitted) {
      throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.ENQUIRY_NOT_ADMITTED);
    }
    return draftOf(row);
  }

  private async resource(row: EnquiryView): Promise<EnquiryResource> {
    return enquiryResource(row, await this.people.describe(authorIdsOf([row])));
  }

  /** The active enquiry; 404 when it is gone, deactivated, or hidden from the caller by the database. */
  private async activeRow(tx: Tx, id: string): Promise<EnquiryRow> {
    const row = await this.enquiries.find(tx, id, true);
    if (!row || row.status === 0) throw AppException.notFound();
    return row;
  }

  /** The year named, or the Institution's current one: active and the Institution's own. */
  private async requireYear(
    tx: Tx,
    institutionId: string,
    yearId: string | undefined,
  ): Promise<{ id: string; start_date: string; end_date: string }> {
    let query = tx
      .selectFrom('academic_years')
      .select(['id', 'start_date', 'end_date', 'status'])
      .where('institution_id', '=', institutionId);
    query =
      yearId === undefined ? query.where('is_current', '=', true) : query.where('id', '=', yearId);
    const year = await query.executeTakeFirst();
    if (!year) {
      if (yearId === undefined) {
        throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.YEAR_NOT_ACTIVE);
      }
      throw AppException.validation([fieldError('academicYearId', FieldErrorCode.INVALID_VALUE)]);
    }
    if (year.status !== 1) throw AppException.referenceInactive('academicYearId');
    return year;
  }

  private async requireClass(tx: Tx, institutionId: string, classId: string): Promise<void> {
    const found = await tx
      .selectFrom('classes')
      .select('status')
      .where('id', '=', classId)
      .where('institution_id', '=', institutionId)
      .executeTakeFirst();
    if (!found) {
      throw AppException.validation([fieldError('classId', FieldErrorCode.INVALID_VALUE)]);
    }
    if (found.status !== 1) throw AppException.referenceInactive('classId');
  }

  /** An active staff member of the Society who reaches the Institution, so they can open the enquiry they are given. */
  private async requireStaff(
    tx: Tx,
    societyId: string,
    institutionId: string,
    staffId: string,
  ): Promise<void> {
    const staff = await tx
      .selectFrom('staff_members')
      .select(['user_id', 'status'])
      .where('id', '=', staffId)
      .where('society_id', '=', societyId)
      .executeTakeFirst();
    if (!staff) {
      throw AppException.validation([
        fieldError('assignedStaffMemberId', FieldErrorCode.INVALID_VALUE),
      ]);
    }
    if (staff.status !== 1) throw AppException.referenceInactive('assignedStaffMemberId');
    const reach = await this.grants.staffInstitutionIds(staff.user_id, societyId, tx);
    if (!reach.includes(institutionId)) {
      throw AppException.validation([
        fieldError('assignedStaffMemberId', FieldErrorCode.INVALID_VALUE),
      ]);
    }
  }

  private record(
    tx: Tx,
    action: string,
    row: EnquiryRow,
    values: { before?: AuditValues; after?: AuditValues },
  ): Promise<string> {
    return this.audit.record(tx, {
      action,
      institutionId: row.institution_id,
      societyId: row.society_id,
      entityType: 'admission_enquiry',
      entityId: row.id,
      ...values,
    });
  }
}

function draftOf(row: EnquiryRow): StudentDraft {
  const country = row.student_country_code;
  const parents = [
    {
      name: row.father_name,
      phone: row.father_phone,
      occupation: row.father_occupation,
      relation: 1,
    },
    {
      name: row.mother_name,
      phone: row.mother_phone,
      occupation: row.mother_occupation,
      relation: 2,
    },
  ].filter((parent): parent is typeof parent & { name: string } => parent.name !== null);
  return {
    fromEnquiryId: row.id,
    institutionId: row.institution_id,
    firstName: row.student_first_name,
    lastName: row.student_last_name,
    gender: row.gender,
    dateOfBirth: row.date_of_birth,
    mobile: { countryCode: country, number: row.student_phone },
    contactEmail: row.email,
    address:
      row.residential_address === null ? null : { line1: row.residential_address.slice(0, 255) },
    enrolment: {
      academicYearId: row.academic_year_id,
      classId: row.admission_for_class_id,
      sectionId: null,
      rollNumber: null,
    },
    guardians: parents.map((parent, index) => ({
      firstName: parent.name,
      lastName: null,
      relation: parent.relation,
      phone: parent.phone === null ? null : { countryCode: country, number: parent.phone },
      email: index === 0 ? row.email : null,
      occupation: parent.occupation,
      isPrimary: index === 0,
      isEmergencyContact: index === 0,
    })),
  };
}
