import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { Tx } from '../../platform/database/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';

/**
 * What Exams asks of People for a student's results (EXM-23): who may read them, in which context, and which
 * enrolment is the student's in a year. The students belong to People, which provides this (SDD 9.3 rules 1 and 7).
 */
export abstract class StudentResultAccess {
  /**
   * The student's Institution context for the caller: an Owner or an Admin of the Institution; a teacher or staff
   * member for a student of their own sections this year (403 `NOT_ASSIGNED`); a parent for their own child (404 for
   * any other, 403 `CHILD_ACCESS_BLOCKED` for a blocked one). 404 for a student out of reach.
   */
  abstract contextOf(principal: Principal, studentId: string): Promise<InstitutionContext>;

  /** The student's active enrolment in the academic year, or `undefined` when they were not enrolled in it. */
  abstract enrolmentIn(
    tx: Tx,
    studentId: string,
    academicYearId: string,
  ): Promise<string | undefined>;
}
