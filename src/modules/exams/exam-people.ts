import type { Tx } from '../../platform/database/index.js';

/** One person to tell about a datesheet, and the child it is for. */
export interface ExamReceiver {
  userId: string;
  studentId: string;
}

/** A student on the roll of a section on a day, as a marks sheet lists them. */
export interface ExamStudent {
  studentEnrolmentId: string;
  studentId: string;
  rollNumber: string;
  firstName: string;
  lastName: string | null;
  /** The student's photo (Files purpose 3); `null` when there is none. */
  photoFileId: string | null;
}

/**
 * What Exams asks of People about the staff of a paper. The staff records belong to People, which provides this
 * (SDD 9.3 rules 1 and 7). Every call runs in the caller's transaction, under row-level security. Each call names the
 * field it is about, so a refusal points at the right one.
 */
export abstract class ExamPeople {
  /**
   * The teacher of a paper's subject: found (404 otherwise), active (422 `REFERENCE_INACTIVE` on `field`), not blocked
   * (422 `STAFF_BLOCKED`), with this Institution as home (422 `STAFF_NOT_AT_INSTITUTION`, as an extra Institution is
   * view-only), and able to teach the subject (422 `SUBJECT_NOT_TAUGHT`).
   */
  abstract requireSubjectTeacher(
    tx: Tx,
    staffMemberId: string,
    institutionId: string,
    subjectId: string,
    field: string,
  ): Promise<void>;

  /** An invigilator: the same as the teacher of a subject, without the subject, since anyone on the staff may invigilate. */
  abstract requireInvigilator(
    tx: Tx,
    staffMemberId: string,
    institutionId: string,
    field: string,
  ): Promise<void>;

  /** The students placed in the section on the date (DDD 13.2), by roll number: the roll of a paper's marks sheet. */
  abstract placedOn(tx: Tx, sectionId: string, date: string): Promise<ExamStudent[]>;

  /** The people with a login who guard the students placed in the section on the date, each with the child. */
  abstract guardianReceivers(tx: Tx, sectionId: string, date: string): Promise<ExamReceiver[]>;

  /** The people behind these active staff members, each once. */
  abstract staffUserIds(tx: Tx, staffMemberIds: readonly string[]): Promise<readonly string[]>;
}
