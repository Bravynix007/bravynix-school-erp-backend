import { RoleCode } from '../../common/auth/roles.js';
import type { Notice } from '../../platform/notifications/index.js';
import type { AnnouncementReceiver } from './announcement-people.js';

/** Who an announcement is for (DDD 9.8). */
export const AudienceType = {
  All: 1,
  Teachers: 2,
  Students: 3,
  Section: 4,
  Student: 5,
  StaffMember: 6,
} as const;
export type AudienceType = (typeof AudienceType)[keyof typeof AudienceType];

export const AUDIENCE_TYPES: readonly AudienceType[] = [1, 2, 3, 4, 5, 6];

/** The category of an announcement in the inbox and in the settings (DDD 9.8). */
export const ANNOUNCEMENT_CATEGORY = 8;
/** The screen a notice about an announcement opens (DDD 9.8): the inbox item itself. */
export const ANNOUNCEMENT_TARGET = 12;

const ONLY_FOR_YOU = 1;
const ALL = 2;
const ALL_TEACHERS = 3;
const ALL_STUDENTS = 4;

/**
 * The audiences a role may send to (API design 10.23, PRD 7.17): an Owner and an Admin the three groups, one student and
 * one staff member; a teacher everyone of their home Institution, the students of a section they lead or teach, a
 * student of those sections and a colleague. An Admin's section is not offered: no one asked for it.
 */
export function audiencesOf(role: number | null): readonly AudienceType[] {
  switch (role) {
    case RoleCode.SocietyOwner:
    case RoleCode.InstitutionAdmin:
      return [
        AudienceType.All,
        AudienceType.Teachers,
        AudienceType.Students,
        AudienceType.Student,
        AudienceType.StaffMember,
      ];
    case RoleCode.TeacherStaff:
      return [
        AudienceType.All,
        AudienceType.Section,
        AudienceType.Student,
        AudienceType.StaffMember,
      ];
    default:
      return [];
  }
}

/** The target an audience type needs (the same one, exactly: DDD 9.8 check). */
export const TARGET_FIELD = {
  [AudienceType.Section]: 'targetSectionId',
  [AudienceType.Student]: 'targetStudentId',
  [AudienceType.StaffMember]: 'targetStaffMemberId',
} as const;

/** The inbox tab an announcement lands in: the group it was sent to, or "Only for you" for one person or section. */
export function inboxTabOf(audience: AudienceType): 1 | 2 | 3 | 4 {
  switch (audience) {
    case AudienceType.All:
      return ALL;
    case AudienceType.Teachers:
      return ALL_TEACHERS;
    case AudienceType.Students:
      return ALL_STUDENTS;
    default:
      return ONLY_FOR_YOU;
  }
}

/** What the notice says: the title and body as the sender wrote them, with the sender's name beside it. */
export interface AnnouncementNoticeFields {
  id: string;
  societyId: string;
  institutionId: string;
  audience: AudienceType;
  title: string;
  body: string;
  senderDisplayName: string;
  occurredAt: Date;
}

/** One notice for one Institution's receivers; the key names the announcement and the Institution (never twice). */
export function announcementNotice(
  fields: AnnouncementNoticeFields,
  receivers: readonly AnnouncementReceiver[],
): Notice {
  return {
    societyId: fields.societyId,
    institutionId: fields.institutionId,
    sourceKey: `announcement:${fields.id}:${fields.institutionId}`,
    occurredAt: fields.occurredAt,
    category: ANNOUNCEMENT_CATEGORY,
    tab: inboxTabOf(fields.audience),
    title: fields.title,
    body: fields.body,
    senderDisplayName: fields.senderDisplayName,
    target: { type: ANNOUNCEMENT_TARGET, id: fields.id },
    receivers: receivers.map((r) => ({ userId: r.userId, studentId: r.studentId })),
  };
}

/** Each person once (the first child named wins), without the sender, who is not told of their own message. */
export function uniqueReceivers(
  receivers: readonly AnnouncementReceiver[],
  senderId: string,
): AnnouncementReceiver[] {
  const seen = new Map<string, AnnouncementReceiver>();
  for (const receiver of receivers) {
    if (receiver.userId !== senderId && !seen.has(receiver.userId)) {
      seen.set(receiver.userId, receiver);
    }
  }
  return [...seen.values()];
}
