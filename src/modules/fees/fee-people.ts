import type { Tx } from '../../platform/database/index.js';

/** A student the fees of a class or section bill: the enrolment, and the section the student sits in now. */
export interface FeeStudent {
  studentEnrolmentId: string;
  studentId: string;
  /** The section of the enrolment's latest placement; `null` when it was never placed. */
  sectionId: string | null;
}

/**
 * What Fees asks of People: who is billed. The enrolments and placements belong to People, which provides this
 * (SDD 9.3 rules 1 and 7). Every call runs in the caller's transaction, under row-level security.
 */
export abstract class FeePeople {
  /**
   * The active students enrolled in the class in the year, by enrolment, with the section each sits in (the latest
   * placement). With `sectionId`, only those whose section is that one.
   */
  abstract billable(
    tx: Tx,
    academicYearId: string,
    classId: string,
    sectionId?: string,
  ): Promise<FeeStudent[]>;
}
