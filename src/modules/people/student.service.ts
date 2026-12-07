import { HttpStatus, Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult, warnings } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { authorIdsOf } from '../../common/http/author-stamps.js';
import { changedColumns } from '../../common/http/changed-columns.js';
import { ErrorCode, FieldErrorCode, ResultCode } from '../../common/http/error-codes.js';
import { requireVersion } from '../../common/http/require-version.js';
import { newId } from '../../common/ids/ids.js';
import { pageMeta, pageOffset, parseSort } from '../../common/pagination/pagination.js';
import { Clock, dayBefore } from '../../common/time/clock.js';
import { fieldError } from '../../common/validation/field-error.js';
import type { PhoneDto } from '../../common/validation/phone.dto.js';
import { AuditService } from '../../platform/audit/index.js';
import {
  DatabaseService,
  insertStamp,
  isDuplicateOn,
  updateStamp,
  type Tx,
} from '../../platform/database/index.js';
import { FileDirectory, FilePurpose } from '../../platform/files/index.js';
import { AccountDirectory, PersonDirectory } from '../../platform/identity/index.js';
import { MasterReferences, placeOf } from '../../platform/masters/index.js';
import {
  InstitutionDirectory,
  ScopeService,
  type InstitutionContext,
} from '../../platform/tenancy/index.js';
import {
  AcademicYearDirectory,
  ClassDirectory,
  SectionDirectory,
} from '../academic-setup/index.js';
import { EnquiryConversion } from '../admissions/index.js';
import { AttendanceRegisters } from '../attendance/index.js';
import { FeeAccounts } from '../fees/index.js';
import { outcomeOf } from './promotion.rules.js';
import { StudentClassroomService } from './student-classroom.service.js';
import { StudentContext } from './student-context.js';
import {
  StudentIdentityRepository,
  type StudentIdentityRow,
} from './student-identity.repository.js';
import { AADHAAR_EXISTS_IN_SOCIETY, StudentIdentityService } from './student-identity.service.js';
import {
  STUDENT_SORT_FIELDS,
  type CorrectStudentClassDto,
  type CreateStudentDto,
  type DeactivateStudentQueryDto,
  type ListStudentsQueryDto,
  type MoveStudentDto,
  type StudentEnrolmentDto,
  type UpdateStudentDto,
} from './student.dto.js';
import {
  StudentRepository,
  type GuardianRow,
  type PlacedRow,
  type StudentChanges,
  type StudentRow,
} from './student.repository.js';
import {
  studentResource,
  studentSummary,
  type StudentClassroomResource,
  type StudentResource,
  type StudentSummary,
} from './student.resource.js';
import {
  defaultMoveDate,
  requireValidDates,
  requireValidMoveDate,
  requireValidStudent,
  enrolmentAuditView,
  studentAuditView,
  type EnrolmentEnding,
} from './student.rules.js';

const ADMISSION_NO = 'uq_students_institution_admission_no';
const ROLL_NUMBER = 'uq_placements_roll';
const ONE_PHOTO_PER_CHILD = 'uq_students_photo';

/** A unique violation on the Admission ID, the roll number or the photo, in the words of the API (API design 12). */
function translate(error: unknown): unknown {
  if (isDuplicateOn(error, ADMISSION_NO))
    return AppException.conflict(ErrorCode.ADMISSION_NO_TAKEN);
  if (isDuplicateOn(error, ROLL_NUMBER)) return AppException.conflict(ErrorCode.ROLL_NUMBER_TAKEN);
  if (isDuplicateOn(error, ONE_PHOTO_PER_CHILD)) {
    return AppException.validation([fieldError('photoFileId', FieldErrorCode.INVALID_VALUE)]);
  }
  return error;
}

/** STU-05 reason 2, and the enrolment outcome 3 Left (DDD 9.6). */
const MADE_BY_MISTAKE = 2;
const ENROLMENT_LEFT = 3;

/** A student to add: STU-02's body, or a row of the CSV import, which has no mobile number of the student's own. */
export type NewStudent = Omit<CreateStudentDto, 'mobile'> & { mobile: PhoneDto | null };

/** The ID, the day and the sealed Aadhaar number a student is added with (`prepare`). */
export type PreparedStudent = {
  id: string;
  today: string;
  aadhaar: ReturnType<StudentIdentityService['seal']>;
};

/** What `addWithin` made, for the answer of STU-02 and for what follows the commit. */
export interface AddedStudent {
  row: StudentRow;
  placed: PlacedRow;
  guardianRows: GuardianRow[];
  identity: StudentIdentityRow | undefined;
  elsewhere: boolean;
  /** The guardian logins linked or made, to be sent their welcome mail once the transaction has committed. */
  emails: string[];
  societyName: string | null;
  overCapacity: boolean;
}

/** The warning of STU-02 when the section now holds more students than its capacity (PRD 7.3). */
const SECTION_OVER_CAPACITY = 'SECTION_OVER_CAPACITY';

/**
 * STU-01 to STU-05 and STU-08 (API design 9.6): the students of an Institution, each with the class and section they
 * sit in and their guardians. Society Owners reach every active Institution of their Society and Institution Admins
 * their own; a student whose Institution the caller does not reach is 404, never 403 (SDD 12.4). A Teacher or Staff
 * member gets the classroom view of their own sections' students (`StudentClassroomService`). The identity numbers
 * arrive in a later slice.
 */
@Injectable()
export class StudentService {
  constructor(
    private readonly database: DatabaseService,
    private readonly students: StudentRepository,
    private readonly scope: ScopeService,
    private readonly context: StudentContext,
    private readonly accounts: AccountDirectory,
    private readonly people: PersonDirectory,
    private readonly masters: MasterReferences,
    private readonly files: FileDirectory,
    private readonly years: AcademicYearDirectory,
    private readonly sections: SectionDirectory,
    private readonly classes: ClassDirectory,
    private readonly institutions: InstitutionDirectory,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly classroom: StudentClassroomService,
    private readonly identities: StudentIdentityRepository,
    private readonly identity: StudentIdentityService,
    private readonly registers: AttendanceRegisters,
    private readonly fees: FeeAccounts,
    private readonly enquiries: EnquiryConversion,
  ) {}

  /**
   * STU-02: adds a student with the class and section they start in, and their guardians, in one transaction. A
   * guardian's email links the person it belongs to (one email can be several children's, PRD decision 12) or makes
   * a Pending account; the welcome mails go after the commit. The placement starts on `admissionDate`, or today.
   * 409 `ADMISSION_NO_TAKEN`, 409 `ROLL_NUMBER_TAKEN`; 422 `YEAR_NOT_ACTIVE`, `INACTIVE_SECTION`,
   * `SECTION_NOT_IN_CLASS`, `PRIMARY_GUARDIAN_REQUIRED`, `ENQUIRY_NOT_ADMITTED`; 409 `ENQUIRY_ALREADY_CONVERTED` (`fromEnquiryId`); 409 `ROLE_CONFLICT` (a Super Admin) and `ACCOUNT_BLOCKED` for a guardian
   * email that cannot be linked. A section over its capacity is a warning, not a stop.
   */
  async create(principal: Principal, body: CreateStudentDto): Promise<ApiResult<StudentResource>> {
    const context = await this.scope.requireInstitution(principal, body.institutionId);
    const prepared = this.prepare(body);
    const added = await this.database
      .transaction(context.tenant, async (tx) => {
        // The enquiry is taken first, so two students made from one wait on it and the second is refused.
        const enquiry = body.fromEnquiryId
          ? await this.enquiries.take(tx, body.fromEnquiryId, context.institutionId)
          : null;
        const result = await this.addWithin(tx, principal.personId, context, body, prepared);
        if (enquiry) await this.enquiries.link(tx, enquiry, prepared.id, principal.personId);
        return result;
      })
      .catch((error: unknown) => {
        throw translate(error);
      });
    this.welcome(added);
    const resource = await this.resource(
      added.row,
      added.placed,
      added.guardianRows,
      added.identity,
    );
    const caution = [
      ...(added.overCapacity ? [SECTION_OVER_CAPACITY] : []),
      ...(added.elsewhere ? [AADHAAR_EXISTS_IN_SOCIETY] : []),
    ];
    return new ApiResult(resource, {
      status: HttpStatus.CREATED,
      code: ResultCode.CREATED,
      meta: caution.length > 0 ? warnings(...caution) : null,
    });
  }

  /**
   * What a new student needs before a transaction opens: the body satisfies the rules that need no lookup (400, 422
   * `PRIMARY_GUARDIAN_REQUIRED`), the new ID is made and the Aadhaar number is checked and sealed under it.
   */
  prepare(body: NewStudent): PreparedStudent {
    const today = this.clock.todayIst();
    requireValidStudent(body, today);
    const id = newId();
    return { id, today, aadhaar: this.identity.seal(id, body.identity) };
  }

  /**
   * STU-02's work in the caller's transaction, shared with the CSV import, which adds a hundred students in one:
   * makes the student, enrolment, placement, guardians (and their logins) and audit entry. A unique violation on the
   * Admission ID or roll number is thrown as the database raised it; `translate` words it.
   */
  async addWithin(
    tx: Tx,
    by: string,
    context: InstitutionContext,
    body: NewStudent,
    { id, today, aadhaar }: PreparedStudent = this.prepare(body),
  ): Promise<AddedStudent> {
    await this.requireReferences(tx, body, context.institutionId);
    const {
      capacity,
      startDate: yearStart,
      endDate: yearEnd,
    } = await this.requirePlace(tx, body.enrolment, context.institutionId);
    const start = placementStart(body.admissionDate ?? null, today, yearStart, yearEnd);
    const guardians = [];
    for (const guardian of body.guardians) {
      const person =
        guardian.email == null
          ? null
          : await this.accounts.linkGuardian(
              tx,
              {
                email: guardian.email,
                firstName: guardian.firstName,
                lastName: guardian.lastName ?? undefined,
              },
              by,
            );
      guardians.push({ guardian, person });
    }

    const base = {
      society_id: context.societyId,
      institution_id: context.institutionId,
      ...insertStamp(by),
    };
    const row = await this.students.insert(tx, {
      ...base,
      id,
      admission_no: body.admissionNo ?? null,
      first_name: body.firstName,
      last_name: body.lastName ?? null,
      gender: body.gender ?? null,
      date_of_birth: body.dateOfBirth ?? null,
      blood_group: body.bloodGroup ?? null,
      nationality: body.nationality ?? null,
      photo_file_id: body.photoFileId ?? null,
      admission_date: body.admissionDate ?? null,
      contact_email: body.contactEmail?.toLowerCase() ?? null,
      country_code: body.mobile?.countryCode ?? null,
      mobile_number: body.mobile?.number ?? null,
      alternate_number: body.alternateNumber ?? null,
      address_line_1: body.address?.line1 ?? null,
      address_line_2: body.address?.line2 ?? null,
      country_id: body.address?.countryId ?? null,
      state_id: body.address?.stateId ?? null,
      city_id: body.address?.cityId ?? null,
      pincode: body.address?.pincode ?? null,
    });
    const enrolment = await this.students.insertEnrolment(tx, {
      ...base,
      academic_year_id: body.enrolment.academicYearId,
      student_id: id,
      class_id: body.enrolment.classId,
      enrolled_date: start,
    });
    const placement = await this.students.insertPlacement(tx, {
      ...base,
      academic_year_id: body.enrolment.academicYearId,
      student_enrolment_id: enrolment.id,
      class_id: body.enrolment.classId,
      section_id: body.enrolment.sectionId,
      roll_number: body.enrolment.rollNumber,
      start_date: start,
    });
    await this.fees.place(
      tx,
      {
        institutionId: context.institutionId,
        academicYearId: body.enrolment.academicYearId,
        classId: body.enrolment.classId,
        sectionId: body.enrolment.sectionId,
      },
      [enrolment.id],
    );
    const guardianRows = await this.students.insertGuardians(
      tx,
      guardians.map(({ guardian, person }) => ({
        ...base,
        student_id: id,
        user_id: person?.id ?? null,
        first_name: guardian.firstName,
        last_name: guardian.lastName ?? null,
        relation: guardian.relation,
        country_code: guardian.phone.countryCode,
        phone_number: guardian.phone.number,
        alternate_phone: guardian.alternatePhone ?? null,
        email: person?.email ?? null,
        occupation: guardian.occupation ?? null,
        is_primary: guardian.isPrimary,
        is_emergency_contact: guardian.isEmergencyContact,
      })),
    );
    const written = await this.identity.write(
      tx,
      row,
      aadhaar,
      body.identity?.birthCertificateNumber,
      by,
    );
    const placed: PlacedRow = {
      placement_id: placement.id,
      enrolment_id: enrolment.id,
      academic_year_id: placement.academic_year_id,
      class_id: placement.class_id,
      section_id: placement.section_id,
      roll_number: placement.roll_number,
      start_date: placement.start_date,
      enrolled_date: enrolment.enrolled_date,
    };
    await this.audit.record(tx, {
      action: 'student.created',
      institutionId: context.institutionId,
      entityType: 'student',
      entityId: id,
      after: studentAuditView(row, placed, guardianRows),
    });
    const society = await this.institutions.names(tx, [context.institutionId]);
    return {
      row,
      placed,
      guardianRows,
      identity: written.row,
      elsewhere: written.elsewhere,
      emails: guardians.flatMap(({ person }) => (person ? [person.email] : [])),
      societyName: society.get(context.institutionId)?.societyName ?? null,
      overCapacity: await this.overCapacity(tx, body.enrolment, capacity),
    };
  }

  /** The welcome mail of each guardian login a committed `addWithin` linked or made. */
  welcome(added: Pick<AddedStudent, 'emails' | 'societyName'>): void {
    for (const email of added.emails) {
      this.accounts.welcomeAs({ email }, RoleCode.StudentParent, added.societyName);
    }
  }

  /**
   * STU-01: the students whose Institution the caller reaches, a page at a time; one Institution when `institutionId`
   * names it (404 when the caller does not reach it). Each is listed with the section they were last placed in, or the
   * one of `academicYearId`, and `classId` and `sectionId` filter on that. Active students only unless `status` asks
   * for others.
   */
  async list(
    principal: Principal,
    query: ListStudentsQueryDto,
  ): Promise<ApiResult<StudentSummary[] | StudentClassroomResource[]>> {
    if (principal.roleCode === RoleCode.TeacherStaff) return this.classroom.list(principal, query);
    const scope = await this.scope.forPrincipal(principal);
    const institutionIds = query.institutionId
      ? [(await this.scope.requireInstitution(principal, query.institutionId)).institutionId]
      : (scope.tenant.institutionIds ?? []);
    const sort = parseSort(query.sort, STUDENT_SORT_FIELDS, [{ field: 'name', direction: 'asc' }]);
    const { rows, total } = await this.database.transaction(scope.tenant, (tx) =>
      this.students.page(
        tx,
        {
          q: query.q,
          institutionIds,
          statuses: query.status ?? [1],
          academicYearId: query.academicYearId,
          classId: query.classId,
          sectionId: query.sectionId,
        },
        sort,
        query.limit,
        pageOffset(query.page, query.limit),
      ),
    );
    return ApiResult.list(rows.map(studentSummary), pageMeta(query.page, query.limit, total));
  }

  /** STU-03: the profile; 404 for a student who is not at an Institution the caller reaches. */
  async get(principal: Principal, id: string): Promise<StudentResource | StudentClassroomResource> {
    if (principal.roleCode === RoleCode.TeacherStaff) return this.classroom.get(principal, id);
    const context = await this.context.of(principal, id);
    const found = await this.database.transaction(context.tenant, async (tx) => {
      const row = await this.students.find(tx, id);
      if (!row) throw AppException.notFound();
      return {
        row,
        placed: await this.students.placedNow(tx, id),
        guardians: await this.students.guardians(tx, id),
        identity: await this.identities.find(tx, id),
      };
    });
    return this.resource(found.row, found.placed, found.guardians, found.identity);
  }

  /**
   * STU-04: `version` is checked first; a request that changes nothing writes nothing. The dates are checked as they
   * will stand (a date not sent keeps its stored value), and a link that is left alone is not looked at again. A
   * deactivated student is 404. 409 `ADMISSION_NO_TAKEN`; 400 on a photo or place that does not fit.
   */
  async update(principal: Principal, id: string, body: UpdateStudentDto): Promise<StudentResource> {
    const context = await this.context.of(principal, id);
    const today = this.clock.todayIst();
    const updated = await this.database
      .transaction(context.tenant, async (tx) => {
        const current = await this.context.lockedActive(tx, id);
        requireVersion(current, body.version);
        const placed = await this.students.placedNow(tx, id);
        requireValidDates(
          {
            dateOfBirth: body.dateOfBirth === undefined ? current.date_of_birth : body.dateOfBirth,
            admissionDate:
              body.admissionDate === undefined ? current.admission_date : body.admissionDate,
            enrolledDate: placed?.enrolled_date,
          },
          today,
        );
        // `address: null` clears the six columns; an address sent field by field changes only those.
        const address = body.address === null ? NO_ADDRESS : body.address;
        const wanted: StudentChanges = {
          ...(body.firstName === undefined ? {} : { first_name: body.firstName }),
          last_name: body.lastName,
          admission_no: body.admissionNo,
          gender: body.gender,
          date_of_birth: body.dateOfBirth,
          blood_group: body.bloodGroup,
          nationality: body.nationality,
          photo_file_id: body.photoFileId,
          admission_date: body.admissionDate,
          contact_email: body.contactEmail === null ? null : body.contactEmail?.toLowerCase(),
          country_code: body.mobile?.countryCode,
          mobile_number: body.mobile?.number,
          alternate_number: body.alternateNumber,
          address_line_1: address?.line1,
          address_line_2: address?.line2,
          country_id: address?.countryId,
          state_id: address?.stateId,
          city_id: address?.cityId,
          pincode: address?.pincode,
        };
        const changes = changedColumns(current, wanted) as StudentChanges;
        const guardians = await this.students.guardians(tx, id);
        const identity = await this.identities.find(tx, id);
        if (Object.keys(changes).length === 0) return { row: current, placed, guardians, identity };

        const placeChanged =
          'country_id' in changes || 'state_id' in changes || 'city_id' in changes;
        if (placeChanged) {
          await this.masters.requirePlace(
            tx,
            { ...placeOf(current), ...placeOf(changes) },
            'address',
            placeOf(current),
          );
        }
        if (changes.photo_file_id) {
          await this.files.requireReady(
            tx,
            changes.photo_file_id,
            { purpose: FilePurpose.StudentPhoto, institutionId: current.institution_id },
            'photoFileId',
          );
        }
        const row = await this.students.update(tx, id, {
          ...changes,
          ...updateStamp(principal.personId),
        });
        await this.audit.record(tx, {
          action: 'student.updated',
          institutionId: row.institution_id,
          entityType: 'student',
          entityId: id,
          before: studentAuditView(current, placed, guardians),
          after: studentAuditView(row, placed, guardians),
        });
        return { row, placed, guardians, identity };
      })
      .catch((error: unknown) => {
        throw translate(error);
      });
    return this.resource(updated.row, updated.placed, updated.guardians, updated.identity);
  }

  /**
   * STU-05: deactivates a student with a reason; nothing is deleted. The Admission ID and the roll number are free
   * again, because the open placement ends today, and the enrolment ends with the child: left today (outcome Left),
   * or cancelled when the record was made by mistake or the enrolment had not begun (it never took effect, so
   * attendance leaves the child out, DDD 13.2). Both dates stay inside the year, so a year that has ended but not been
   * promoted ends them on its last day. The guardians keep their rows but lose the child, as the section blocks and
   * the parent's reads look only at active students. 404 when already deactivated.
   */
  async deactivate(
    principal: Principal,
    id: string,
    body: DeactivateStudentQueryDto,
  ): Promise<{ id: string; status: 0 }> {
    const context = await this.context.of(principal, id);
    const today = this.clock.todayIst();
    await this.database.transaction(context.tenant, async (tx) => {
      const current = await this.context.lockedActive(tx, id);
      const placed = await this.students.openPlacement(tx, id);
      const guardians = await this.students.guardians(tx, id);
      let ending: EnrolmentEnding | undefined;
      if (placed) {
        const year = await this.years.openYear(tx, placed.academic_year_id, context.institutionId);
        const inYear = (day: string) => (year ? earlier(day, year.endDate) : day);
        const cancelled = body.reason === MADE_BY_MISTAKE || placed.enrolled_date > today;
        ending = cancelled
          ? {
              placementEnd: inYear(later(today, placed.start_date)),
              status: 0,
              left: null,
              outcome: null,
            }
          : {
              placementEnd: inYear(later(today, placed.start_date)),
              status: 1,
              left: inYear(later(today, placed.enrolled_date)),
              outcome: ENROLMENT_LEFT,
            };
        await this.students.updatePlacement(tx, placed.placement_id, {
          end_date: ending.placementEnd,
          ...updateStamp(principal.personId),
        });
        await this.students.updateEnrolment(tx, placed.enrolment_id, {
          ...(cancelled ? { status: 0 } : { left_date: ending.left, outcome: ending.outcome }),
          ...updateStamp(principal.personId),
        });
        if (cancelled) {
          await this.fees.cancel(
            tx,
            {
              institutionId: context.institutionId,
              academicYearId: placed.academic_year_id,
              classId: placed.class_id,
            },
            placed.enrolment_id,
          );
        }
      }
      const row = await this.students.update(tx, id, {
        status: 0,
        inactive_reason: body.reason,
        inactive_at: this.clock.now(),
        ...updateStamp(principal.personId),
      });
      await this.audit.record(tx, {
        action: 'student.deactivated',
        institutionId: row.institution_id,
        entityType: 'student',
        entityId: id,
        before: {
          ...studentAuditView(current, placed, guardians),
          ...enrolmentAuditView(undefined),
        },
        after: { ...studentAuditView(row, placed, guardians), ...enrolmentAuditView(ending) },
      });
    });
    return { id, status: 0 };
  }

  /**
   * STU-08: moves the student to another section of their class, or gives them another roll number, from
   * `effectiveDate` (today when absent; not in the future, not before the current placement began). The open
   * placement ends the day before and a new one begins; on the day the current one began there is nothing to close,
   * so it is corrected in place. A request that changes nothing writes nothing. The class and the year stay (a new
   * class is promotion). 409 `ROLL_NUMBER_TAKEN`; 422 `INACTIVE_SECTION`, `SECTION_NOT_IN_CLASS`, `YEAR_NOT_ACTIVE`;
   * a full section is a warning, not a stop. A deactivated student is 404.
   */
  async move(
    principal: Principal,
    id: string,
    body: MoveStudentDto,
  ): Promise<ApiResult<StudentResource>> {
    const context = await this.context.of(principal, id);
    const today = this.clock.todayIst();
    const moved = await this.database
      .transaction(context.tenant, async (tx) => {
        const row = await this.context.lockedActive(tx, id);
        const open = await this.students.openPlacement(tx, id);
        if (!open) throw AppException.notFound();
        const guardians = await this.students.guardians(tx, id);
        const identity = await this.identities.find(tx, id);
        const sectionId = body.sectionId ?? open.section_id;
        const rollNumber = body.rollNumber ?? open.roll_number;
        if (sectionId === open.section_id && rollNumber === open.roll_number) {
          return { row, placed: open, guardians, identity, overCapacity: false };
        }
        const { capacity, endDate: yearEnd } = await this.requirePlace(
          tx,
          { academicYearId: open.academic_year_id, classId: open.class_id, sectionId },
          context.institutionId,
        );
        const effective = body.effectiveDate ?? defaultMoveDate(open.start_date, today, yearEnd);
        requireValidMoveDate(effective, open.start_date, today, yearEnd);
        if (sectionId !== open.section_id) {
          await this.requireRegistersKept(tx, open, effective);
        }
        let placement: { id: string; start_date: string };
        if (effective === open.start_date) {
          await this.students.updatePlacement(tx, open.placement_id, {
            section_id: sectionId,
            roll_number: rollNumber,
            ...updateStamp(principal.personId),
          });
          placement = { id: open.placement_id, start_date: open.start_date };
        } else {
          await this.students.updatePlacement(tx, open.placement_id, {
            end_date: dayBefore(effective),
            ...updateStamp(principal.personId),
          });
          placement = await this.students.insertPlacement(tx, {
            society_id: row.society_id,
            institution_id: row.institution_id,
            ...insertStamp(principal.personId),
            academic_year_id: open.academic_year_id,
            student_enrolment_id: open.enrolment_id,
            class_id: open.class_id,
            section_id: sectionId,
            roll_number: rollNumber,
            start_date: effective,
          });
        }
        if (sectionId !== open.section_id) {
          await this.fees.place(
            tx,
            {
              institutionId: context.institutionId,
              academicYearId: open.academic_year_id,
              classId: open.class_id,
              sectionId,
            },
            [open.enrolment_id],
          );
        }
        const placed: PlacedRow = {
          ...open,
          placement_id: placement.id,
          section_id: sectionId,
          roll_number: rollNumber,
          start_date: placement.start_date,
        };
        await this.audit.record(tx, {
          action: 'student.placement_changed',
          institutionId: row.institution_id,
          entityType: 'student',
          entityId: id,
          before: studentAuditView(row, open, guardians),
          after: studentAuditView(row, placed, guardians),
        });
        return {
          row,
          placed,
          guardians,
          identity,
          overCapacity: await this.overCapacity(
            tx,
            { academicYearId: open.academic_year_id, sectionId },
            capacity,
          ),
        };
      })
      .catch((error: unknown) => {
        throw translate(error);
      });
    const resource = await this.resource(moved.row, moved.placed, moved.guardians, moved.identity);
    return new ApiResult(resource, {
      status: HttpStatus.OK,
      code: ResultCode.OK,
      meta: moved.overCapacity ? warnings(SECTION_OVER_CAPACITY) : null,
    });
  }

  /**
   * STU-12: puts the student in the class they belong in, for the whole of the year they are enrolled in: the
   * enrolment and every placement of it take the new class and section, the open one with the roll number (the
   * current one when not sent), and the dates stay. It is for a class that was wrong from the start (an admission or
   * a promotion into the wrong class), so no new placement begins; a move during the year is STU-08. When the
   * student came from an earlier year, the class cannot be below the one they left, and that year's outcome follows
   * (Repeating in the same class, Promoted in another). 422 `CLASS_UNCHANGED`, `TARGET_CLASS_BELOW_SOURCE`,
   * `NO_CURRENT_PLACEMENT`, `INACTIVE_SECTION`, `SECTION_NOT_IN_CLASS`, `YEAR_NOT_ACTIVE`; 409 `ROLL_NUMBER_TAKEN`;
   * a full section is a warning. A deactivated student is 404.
   */
  async correctClass(
    principal: Principal,
    id: string,
    body: CorrectStudentClassDto,
  ): Promise<ApiResult<StudentResource>> {
    const context = await this.context.of(principal, id);
    const corrected = await this.database
      .transaction(context.tenant, async (tx) => {
        const row = await this.context.lockedActive(tx, id);
        const open = await this.students.openPlacement(tx, id);
        if (!open) throw AppException.businessRule(ErrorCode.NO_CURRENT_PLACEMENT);
        if (body.classId === open.class_id)
          throw AppException.businessRule(ErrorCode.CLASS_UNCHANGED);
        const { capacity } = await this.requirePlace(
          tx,
          {
            academicYearId: open.academic_year_id,
            classId: body.classId,
            sectionId: body.sectionId,
          },
          context.institutionId,
        );
        const previous = await this.students.previousEnrolment(tx, id, open.enrolment_id);
        if (previous && previous.class_id !== body.classId) {
          const below = await this.classes.isBelow(
            tx,
            body.classId,
            previous.class_id,
            context.institutionId,
          );
          if (below === undefined) throw AppException.notFound();
          if (below) throw AppException.businessRule(ErrorCode.TARGET_CLASS_BELOW_SOURCE);
        }
        const guardians = await this.students.guardians(tx, id);
        const identity = await this.identities.find(tx, id);
        const stamp = updateStamp(principal.personId);
        const rollNumber = body.rollNumber ?? open.roll_number;
        const place = { class_id: body.classId, section_id: body.sectionId };
        // The class and section these had are kept in the audit, as the rewrite below leaves no other record of them.
        const others = await this.students.otherPlacements(
          tx,
          open.enrolment_id,
          open.placement_id,
        );
        await this.students.deferPlacementClassKey(tx);
        await this.students.updateEnrolment(tx, open.enrolment_id, {
          class_id: body.classId,
          ...stamp,
        });
        await this.students.updatePlacement(tx, open.placement_id, {
          ...place,
          roll_number: rollNumber,
          ...stamp,
        });
        await this.students.updateOtherPlacements(tx, open.enrolment_id, open.placement_id, {
          ...place,
          ...stamp,
        });
        await this.fees.place(
          tx,
          {
            institutionId: context.institutionId,
            academicYearId: open.academic_year_id,
            classId: body.classId,
            sectionId: body.sectionId,
          },
          [open.enrolment_id],
          open.class_id,
        );
        const outcome = previous && outcomeOf(previous.class_id, body.classId);
        if (previous && outcome !== previous.outcome) {
          await this.students.updateEnrolment(tx, previous.id, { outcome, ...stamp });
        }
        const placed: PlacedRow = { ...open, ...place, roll_number: rollNumber };
        await this.audit.record(tx, {
          action: 'student.class_corrected',
          institutionId: row.institution_id,
          entityType: 'student',
          entityId: id,
          before: {
            ...studentAuditView(row, open, guardians),
            previousOutcome: previous?.outcome ?? null,
            otherPlacements: others.map((placement) => ({
              id: placement.id,
              classId: placement.class_id,
              sectionId: placement.section_id,
              rollNumber: placement.roll_number,
              startDate: placement.start_date,
              endDate: placement.end_date,
            })),
          },
          after: { ...studentAuditView(row, placed, guardians), previousOutcome: outcome ?? null },
        });
        return {
          row,
          placed,
          guardians,
          identity,
          overCapacity: await this.overCapacity(
            tx,
            { academicYearId: open.academic_year_id, sectionId: body.sectionId },
            capacity,
          ),
        };
      })
      .catch((error: unknown) => {
        throw translate(error);
      });
    const resource = await this.resource(
      corrected.row,
      corrected.placed,
      corrected.guardians,
      corrected.identity,
    );
    return new ApiResult(resource, {
      status: HttpStatus.OK,
      code: ResultCode.OK,
      meta: corrected.overCapacity ? warnings(SECTION_OVER_CAPACITY) : null,
    });
  }

  /**
   * STU-06: blocks the guardians' access to an active student (DDD D-02). Only this child is stopped: the siblings
   * stay visible and the guardians' accounts and sessions are untouched. The child stays in a parent's list with
   * `isBlocked: true` and its data answers 403 `CHILD_ACCESS_BLOCKED` once parents have contexts (API design 6.5). 404
   * when deactivated; 409 `INVALID_STATE` when already blocked. The block moves `version` by one.
   */
  async block(principal: Principal, id: string): Promise<StudentResource> {
    return this.setBlock(principal, id, true);
  }

  /** STU-07: lifts the block. 409 `INVALID_STATE` when the student is not blocked; otherwise as STU-06. */
  async unblock(principal: Principal, id: string): Promise<StudentResource> {
    return this.setBlock(principal, id, false);
  }

  private async setBlock(
    principal: Principal,
    id: string,
    blocked: boolean,
  ): Promise<StudentResource> {
    const context = await this.context.of(principal, id);
    const now = this.clock.now();
    const done = await this.database.transaction(context.tenant, async (tx) => {
      const current = await this.context.lockedActive(tx, id);
      if ((current.access_blocked_at !== null) === blocked) {
        throw AppException.conflict(ErrorCode.INVALID_STATE);
      }
      const row = await this.students.update(tx, id, {
        access_blocked_at: blocked ? now : null,
        access_blocked_by: blocked ? principal.personId : null,
        ...updateStamp(principal.personId),
      });
      await this.audit.record(tx, {
        action: blocked ? 'student.blocked' : 'student.unblocked',
        institutionId: row.institution_id,
        entityType: 'student',
        entityId: id,
        before: { isBlocked: !blocked },
        after: { isBlocked: blocked },
      });
      return {
        row,
        placed: await this.students.placedNow(tx, id),
        guardians: await this.students.guardians(tx, id),
        identity: await this.identities.find(tx, id),
      };
    });
    return this.resource(done.row, done.placed, done.guardians, done.identity);
  }

  private async resource(
    row: StudentRow,
    placed: PlacedRow | undefined,
    guardians: readonly GuardianRow[],
    identity: StudentIdentityRow | undefined,
  ): Promise<StudentResource> {
    return studentResource(
      row,
      placed,
      guardians,
      identity,
      await this.people.describe(authorIdsOf([row])),
    );
  }

  /** The photo is a Ready file of this Institution; the place is a chain of the platform masters (400 otherwise). */
  private async requireReferences(
    tx: Tx,
    body: Pick<CreateStudentDto, 'photoFileId' | 'address'>,
    institutionId: string,
  ): Promise<void> {
    if (body.address) {
      await this.masters.requirePlace(tx, body.address, 'address', {});
    }
    if (body.photoFileId) {
      await this.files.requireReady(
        tx,
        body.photoFileId,
        { purpose: FilePurpose.StudentPhoto, institutionId },
        'photoFileId',
      );
    }
  }

  /**
   * A move to another section from `effective` takes the student off the old section's roster from that day on, so it
   * cannot reach back over a day on which the old section's attendance was taken with the student counted (409
   * `ATTENDANCE_TAKEN`, naming the latest such day in `details.attendanceDate`). The move is dated after that day, or
   * the day's attendance is voided first (ATT-06).
   */
  private async requireRegistersKept(tx: Tx, open: PlacedRow, effective: string): Promise<void> {
    const taken = await this.registers.latestTakenDay(
      tx,
      open.section_id,
      effective,
      await this.students.placedAt(tx, open.placement_id),
    );
    if (taken !== undefined) {
      throw new AppException(HttpStatus.CONFLICT, ErrorCode.ATTENDANCE_TAKEN, {
        details: { attendanceDate: taken },
      });
    }
  }

  /**
   * The year is an active year of the Institution (404 for another's, 422 `YEAR_NOT_ACTIVE`), the section is one of
   * the Institution (404) that is open (422 `INACTIVE_SECTION`) and belongs to the class (422 `SECTION_NOT_IN_CLASS`).
   * Returns the section's capacity, or `null` for a section without a limit.
   */
  private async requirePlace(
    tx: Tx,
    enrolment: Pick<StudentEnrolmentDto, 'academicYearId' | 'classId' | 'sectionId'>,
    institutionId: string,
  ): Promise<{ capacity: number | null; startDate: string; endDate: string }> {
    const year = await this.years.openYear(tx, enrolment.academicYearId, institutionId);
    if (year === undefined) throw AppException.notFound();
    if (!year.open) throw AppException.businessRule(ErrorCode.YEAR_NOT_ACTIVE);
    const section = await this.sections.placeOf(tx, enrolment.sectionId);
    if (section?.institutionId !== institutionId) throw AppException.notFound();
    if (section.classId !== enrolment.classId) {
      throw AppException.businessRule(ErrorCode.SECTION_NOT_IN_CLASS);
    }
    if (!section.active) throw AppException.businessRule(ErrorCode.INACTIVE_SECTION);
    return { capacity: section.capacity, startDate: year.startDate, endDate: year.endDate };
  }

  /** Does the section now hold more students than its capacity? A section with no capacity never does. */
  private async overCapacity(
    tx: Tx,
    enrolment: Pick<StudentEnrolmentDto, 'academicYearId' | 'sectionId'>,
    capacity: number | null,
  ): Promise<boolean> {
    if (capacity === null) return false;
    const count = await this.students.sectionCount(
      tx,
      enrolment.academicYearId,
      enrolment.sectionId,
    );
    return count > capacity;
  }
}

/** The later of two `YYYY-MM-DD` days: a record never ends before it began. */
const later = (a: string, b: string): string => (a > b ? a : b);
const earlier = (a: string, b: string): string => (a < b ? a : b);

/** What `address: null` writes: every part of the address empty. */
const NO_ADDRESS = {
  line1: null,
  line2: null,
  countryId: null,
  stateId: null,
  cityId: null,
  pincode: null,
};

/**
 * The first day of the enrolment and placement: inside the year (DATABASE_DESIGN, `enrolled_date` is the first day in
 * this class this year). An admission date before the year starts the year; one after it ends is 400 on
 * `admissionDate`. Without one, today, or the first day of a year that has not begun yet.
 */
export function placementStart(
  admissionDate: string | null,
  today: string,
  yearStart: string,
  yearEnd: string,
): string {
  if (admissionDate !== null && admissionDate > yearEnd) {
    throw AppException.validation([fieldError('admissionDate', FieldErrorCode.INVALID_VALUE)]);
  }
  const day = admissionDate ?? today;
  if (day < yearStart) return yearStart;
  return day > yearEnd ? yearEnd : day;
}
