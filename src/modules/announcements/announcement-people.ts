import type { Tx } from '../../platform/database/index.js';

/** One person to tell, and the child it is about when it is about one. */
export interface AnnouncementReceiver {
  userId: string;
  studentId: string | null;
}

/** A student an announcement may be sent about: where they study and who guards them. */
export interface AnnouncementStudent {
  institutionId: string;
  /** The section the student sits in now, if any. */
  sectionId: string | null;
  receivers: readonly AnnouncementReceiver[];
}

/** A staff member an announcement may be sent to. */
export interface AnnouncementStaff {
  institutionId: string;
  /** The person's login; `null` for a staff member who has none, who is told of nothing. */
  userId: string | null;
}

/**
 * What Announcements asks of People: who the people of an audience are. The staff, the students and the guardians
 * belong to People, which provides this (SDD 9.3 rules 1 and 7). Every call runs in the caller's transaction, under
 * row-level security.
 */
export abstract class AnnouncementPeople {
  /** The Society's Owners who can use the app, each once; none while its Owners section is blocked. */
  abstract ownerUserIds(tx: Tx, societyId: string): Promise<readonly string[]>;

  /** The Teachers and Staff with a login who work at the Institution, each once. */
  abstract teacherUserIds(tx: Tx, institutionId: string): Promise<readonly string[]>;

  /** The Owners and Admins who reach the Institution, each once. */
  abstract adminUserIds(
    tx: Tx,
    societyId: string,
    institutionId: string,
  ): Promise<readonly string[]>;

  /** The people with a login who guard an active student of the Institution, each once. */
  abstract parentUserIds(tx: Tx, institutionId: string): Promise<readonly string[]>;

  /** The people with a login who guard the students placed in the section today, each with the child. */
  abstract sectionReceivers(tx: Tx, sectionId: string): Promise<readonly AnnouncementReceiver[]>;

  /** One active student, or `undefined` for one the caller cannot see or who has left. */
  abstract student(tx: Tx, studentId: string): Promise<AnnouncementStudent | undefined>;

  /** One active staff member, or `undefined` for one the caller cannot see. */
  abstract staffMember(tx: Tx, staffMemberId: string): Promise<AnnouncementStaff | undefined>;
}
