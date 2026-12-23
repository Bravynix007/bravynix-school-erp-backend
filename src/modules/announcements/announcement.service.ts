import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode, ResultCode } from '../../common/http/error-codes.js';
import type { FieldError } from '../../common/http/field-error.type.js';
import { newId } from '../../common/ids/ids.js';
import { fieldError } from '../../common/validation/field-error.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService } from '../../platform/audit/index.js';
import { DatabaseService, type Tx } from '../../platform/database/index.js';
import { IdempotencyService } from '../../platform/idempotency/index.js';
import { PersonDirectory } from '../../platform/identity/index.js';
import { MAX_RECEIVERS, Notifications } from '../../platform/notifications/index.js';
import { ScopeService, type RequestScope } from '../../platform/tenancy/index.js';
import { SectionDirectory, StaffDirectory, TeachingStaff } from '../academic-setup/index.js';
import { AnnouncementPeople, type AnnouncementReceiver } from './announcement-people.js';
import type { SendAnnouncementDto } from './announcement.dto.js';
import { AnnouncementRepository } from './announcement.repository.js';
import {
  AudienceType,
  TARGET_FIELD,
  announcementNotice,
  audiencesOf,
  uniqueReceivers,
} from './announcement.rules.js';

/** The name the idempotency store keeps with an announcement (API design 14.5). */
const SEND_OPERATION = 'announcements.send';

/** 403 `AUDIENCE_NOT_ALLOWED`: a role may send to some audiences and not to others (PRD 7.17). */
const refuse = (): never => {
  throw AppException.forbidden(ErrorCode.AUDIENCE_NOT_ALLOWED);
};

/** What ANN-02 shows the "Send To" picker: the audience types and the places the caller may name. */
export interface AudiencesResource {
  audienceTypes: readonly number[];
  /** Whether an Owner may send to every Institution of the Society at once. */
  allInstitutions: boolean;
  institutionIds: readonly string[];
  /** The sections a teacher leads or teaches in their home Institution, for type 4. */
  sectionIds: readonly string[];
}

/** What ANN-01 answers: the announcement, and how many people it is going to (each person once for each Institution). */
export interface SentAnnouncement {
  id: string;
  recipientCount: number;
}

/** The places an announcement goes to and who is told in each. */
interface Delivery {
  /** The Institution the record carries; none for an Owner's message to all. */
  recordInstitutionId: string | null;
  groups: { institutionId: string; receivers: AnnouncementReceiver[] }[];
}

/**
 * ANN-01 and ANN-02 (API design 10.23, PRD 7.17). The announcement, the audit entry and the notices to every receiver
 * are made in one transaction, so a send that fails tells no one and a retry with the same `Idempotency-Key` tells no
 * one twice. The inbox rows and the pushes are the Notifications worker's. The sender is never told of their own
 * message.
 */
@Injectable()
export class AnnouncementService {
  constructor(
    private readonly database: DatabaseService,
    private readonly repository: AnnouncementRepository,
    private readonly scopes: ScopeService,
    private readonly sections: SectionDirectory,
    private readonly teaching: TeachingStaff,
    private readonly staff: StaffDirectory,
    private readonly people: AnnouncementPeople,
    private readonly persons: PersonDirectory,
    private readonly idempotency: IdempotencyService,
    private readonly notifications: Notifications,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** ANN-02: the audience types of the caller's role and the Institutions and sections they may name. */
  async audiences(principal: Principal): Promise<AudiencesResource> {
    const scope = await this.scopes.forPrincipal(principal);
    const audienceTypes = audiencesOf(principal.roleCode);
    if (audienceTypes.length === 0 || scope.societyId === null) throw AppException.forbidden();
    if (principal.roleCode !== RoleCode.TeacherStaff) {
      return {
        audienceTypes,
        allInstitutions: principal.roleCode === RoleCode.SocietyOwner,
        institutionIds: scope.institutions.map((institution) => institution.id),
        sectionIds: [],
      };
    }
    return this.database.transaction(scope.tenant, async (tx) => {
      const home = await this.homeOf(tx, principal);
      return {
        audienceTypes,
        allInstitutions: false,
        institutionIds: [home],
        sectionIds: [...(await this.teaching.ownSectionIds(tx, principal.personId, home))],
      };
    });
  }

  /**
   * ANN-01: 202 `SENDING`. 403 `AUDIENCE_NOT_ALLOWED` for an audience the role may not send to (a teacher's section
   * they do not lead or teach, a student outside them, a colleague of another Institution); 404 for an Institution,
   * section, student or staff member the caller does not reach; 400 for a missing or surplus target and for an
   * Institution that is not the target's.
   */
  async send(
    principal: Principal,
    key: string | string[] | undefined,
    body: SendAnnouncementDto,
  ): Promise<ApiResult<SentAnnouncement>> {
    const audience = body.audienceType as AudienceType;
    if (!audiencesOf(principal.roleCode).includes(audience)) {
      throw AppException.forbidden(ErrorCode.AUDIENCE_NOT_ALLOWED);
    }
    const targetProblems = targetErrors(audience, body);
    if (targetProblems.length > 0) throw AppException.validation(targetProblems);
    const scope = await this.scopes.forPrincipal(principal);
    if (scope.societyId === null) throw AppException.forbidden();
    const sectionInstitution =
      audience === AudienceType.Section
        ? (await this.sections.contextOf(principal, body.targetSectionId!)).institutionId
        : undefined;
    const societyId = scope.societyId;
    return this.idempotency.run(
      {
        tenant: { ...scope.tenant, personId: principal.personId },
        key,
        operation: SEND_OPERATION,
        request: body,
      },
      async (tx) => {
        const delivery = await this.deliveryOf(tx, principal, scope, body, sectionInstitution);
        const id = newId();
        const now = this.clock.now();
        const sender = (await this.persons.describe([principal.personId], tx)).get(
          principal.personId,
        );
        const senderName = sender?.displayName ?? '';
        const groups = delivery.groups.map((group) => ({
          institutionId: group.institutionId,
          receivers: uniqueReceivers(group.receivers, principal.personId),
        }));
        const recipientCount = groups.reduce((sum, group) => sum + group.receivers.length, 0);
        await this.repository.insert(tx, {
          id,
          created_by: principal.personId,
          society_id: societyId,
          institution_id: delivery.recordInstitutionId,
          sender_role_code: principal.roleCode!,
          sender_display_name: senderName,
          audience_type: audience,
          target_section_id: body.targetSectionId ?? null,
          target_student_id: body.targetStudentId ?? null,
          target_staff_member_id: body.targetStaffMemberId ?? null,
          title: body.title,
          body: body.body,
          recipient_count: recipientCount,
        });
        await this.audit.record(tx, {
          action: 'announcement.send',
          entityType: 'announcement',
          entityId: id,
          societyId,
          institutionId: delivery.recordInstitutionId,
          after: { audienceType: audience, title: body.title, recipientCount },
        });
        for (const group of groups) {
          for (let from = 0; from < group.receivers.length; from += MAX_RECEIVERS) {
            await this.notifications.notify(
              tx,
              announcementNotice(
                {
                  id,
                  societyId,
                  institutionId: group.institutionId,
                  audience,
                  title: body.title,
                  body: body.body,
                  senderDisplayName: senderName,
                  occurredAt: now,
                },
                group.receivers.slice(from, from + MAX_RECEIVERS),
              ),
              principal.personId,
            );
          }
        }
        return {
          result: ApiResult.accepted({ id, recipientCount }, ResultCode.SENDING),
          resourceId: id,
        };
      },
    );
  }

  /** Who is to be told, and where, after every rule of who may send what has been checked. */
  private async deliveryOf(
    tx: Tx,
    principal: Principal,
    scope: RequestScope,
    body: SendAnnouncementDto,
    sectionInstitution: string | undefined,
  ): Promise<Delivery> {
    const audience = body.audienceType as AudienceType;
    const teacher = principal.roleCode === RoleCode.TeacherStaff;
    const home = teacher ? await this.homeOf(tx, principal) : undefined;
    const reached = (id: string): string => {
      if (!scope.institutions.some((institution) => institution.id === id)) {
        throw AppException.notFound();
      }
      return id;
    };
    const sameAs = (derived: string): string => {
      if (body.institutionId != null && body.institutionId !== derived) {
        throw AppException.validation([fieldError('institutionId', FieldErrorCode.INVALID_VALUE)]);
      }
      return reached(derived);
    };
    const ownSections = async (institutionId: string): Promise<ReadonlySet<string>> =>
      this.teaching.ownSectionIds(tx, principal.personId, institutionId);

    if (audience === AudienceType.Section) {
      const institutionId = sameAs(sectionInstitution!);
      if (teacher && !(await ownSections(institutionId)).has(body.targetSectionId!)) refuse();
      return {
        recordInstitutionId: institutionId,
        groups: [
          {
            institutionId,
            receivers: [...(await this.people.sectionReceivers(tx, body.targetSectionId!))],
          },
        ],
      };
    }
    if (audience === AudienceType.Student) {
      const student = await this.people.student(tx, body.targetStudentId!);
      if (!student) throw AppException.notFound();
      const institutionId = sameAs(student.institutionId);
      if (teacher) {
        const sections = await ownSections(institutionId);
        if (student.sectionId === null || !sections.has(student.sectionId)) refuse();
      }
      return {
        recordInstitutionId: institutionId,
        groups: [{ institutionId, receivers: [...student.receivers] }],
      };
    }
    if (audience === AudienceType.StaffMember) {
      const member = await this.people.staffMember(tx, body.targetStaffMemberId!);
      if (!member) throw AppException.notFound();
      const institutionId = sameAs(member.institutionId);
      if (teacher && institutionId !== home) refuse();
      return {
        recordInstitutionId: institutionId,
        groups: [
          {
            institutionId,
            receivers: member.userId === null ? [] : [{ userId: member.userId, studentId: null }],
          },
        ],
      };
    }

    // Everyone, the teachers or the students of an Institution (or, for an Owner, of every one).
    let institutionIds: string[];
    let recordInstitutionId: string | null;
    if (teacher) {
      if (body.institutionId != null && body.institutionId !== home) refuse();
      institutionIds = [home!];
      recordInstitutionId = home!;
    } else if (body.institutionId != null) {
      institutionIds = [reached(body.institutionId)];
      recordInstitutionId = body.institutionId;
    } else if (principal.roleCode === RoleCode.SocietyOwner) {
      institutionIds = scope.institutions.map((institution) => institution.id);
      recordInstitutionId = null;
    } else {
      throw AppException.validation([fieldError('institutionId', FieldErrorCode.REQUIRED)]);
    }
    const groups = [];
    for (const institutionId of institutionIds) {
      groups.push({
        institutionId,
        receivers: await this.audienceOf(tx, scope.societyId!, institutionId, audience),
      });
    }
    return { recordInstitutionId, groups };
  }

  /** The people of one Institution an audience type of the three groups names: no child, since it is about none. */
  private async audienceOf(
    tx: Tx,
    societyId: string,
    institutionId: string,
    audience: AudienceType,
  ): Promise<AnnouncementReceiver[]> {
    const [admins, teachers, parents] = await Promise.all([
      audience === AudienceType.All
        ? this.people.adminUserIds(tx, societyId, institutionId)
        : Promise.resolve([]),
      audience === AudienceType.All || audience === AudienceType.Teachers
        ? this.people.teacherUserIds(tx, institutionId)
        : Promise.resolve([]),
      audience === AudienceType.All || audience === AudienceType.Students
        ? this.people.parentUserIds(tx, institutionId)
        : Promise.resolve([]),
    ]);
    return [...admins, ...teachers, ...parents].map((userId) => ({ userId, studentId: null }));
  }

  /** A teacher writes at their home Institution only (PRD 4): 403 for a person with no staff record. */
  private async homeOf(tx: Tx, principal: Principal): Promise<string> {
    const own = await this.staff.ownRecord(tx, principal.personId);
    if (!own) throw AppException.forbidden();
    return own.homeInstitutionId;
  }
}

/** The target an audience type needs, and none of the others: 400 `REQUIRED` or `FIELD_NOT_ALLOWED` on the field. */
export function targetErrors(audience: AudienceType, body: SendAnnouncementDto): FieldError[] {
  const needed = TARGET_FIELD[audience as keyof typeof TARGET_FIELD];
  const errors: FieldError[] = [];
  for (const field of Object.values(TARGET_FIELD)) {
    const present = body[field] !== undefined;
    if (field === needed && !present) errors.push(fieldError(field, FieldErrorCode.REQUIRED));
    if (field !== needed && present)
      errors.push(fieldError(field, FieldErrorCode.FIELD_NOT_ALLOWED));
  }
  return errors;
}
