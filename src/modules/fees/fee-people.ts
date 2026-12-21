import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { SortKey } from '../../common/pagination/pagination.js';
import type { Tx } from '../../platform/database/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';

/** A student the fees of a class or section bill: the enrolment, and the section the student sits in now. */
export interface FeeStudent {
  studentEnrolmentId: string;
  studentId: string;
  /** The section of the enrolment's latest placement; `null` when it was never placed. */
  sectionId: string | null;
}

/** A student of a class or section as the fee list shows them. */
export interface FeeListedStudent extends FeeStudent {
  firstName: string;
  lastName: string | null;
  /** The student's photo (Files purpose 3); `null` when there is none. */
  photoFileId: string | null;
  admissionNo: string | null;
  rollNumber: string;
}

/** The student of an enrolment as a receipt names them. */
export interface FeeStudentName {
  firstName: string;
  lastName: string | null;
  admissionNo: string | null;
  classId: string;
  /** The section of the enrolment's latest placement; `null` when it was never placed. */
  sectionId: string | null;
}

/** A student a fee notice is about, and the people with a login who guard them. */
export interface FeeGuardians {
  studentEnrolmentId: string;
  studentId: string;
  firstName: string;
  userIds: string[];
}

export type FeeStudentSortField = 'name' | 'rollNumber' | 'admissionNo';

/**
 * What Fees asks of People: who is billed. The enrolments and placements belong to People, which provides this
 * (SDD 9.3 rules 1 and 7). Every call runs in the caller's transaction, under row-level security.
 */
export abstract class FeePeople {
  /**
   * The active students enrolled in the class in the year, by enrolment, with the section each sits in (the latest
   * placement). With `sectionId`, only those whose section is that one. With `withLeft`, the students who left or
   * finished are in too: their enrolment stands, and so does what they owe.
   */
  abstract billable(
    tx: Tx,
    academicYearId: string,
    classId: string,
    sectionId?: string,
    withLeft?: boolean,
  ): Promise<FeeStudent[]>;

  /**
   * One page of the active students placed in the class in the year (the latest placement), in a section when one is
   * named, with the total. `q` searches the name, the Admission ID and the roll number.
   */
  abstract page(
    tx: Tx,
    filter: {
      institutionId: string;
      academicYearId: string;
      classId: string;
      sectionId?: string;
      q?: string;
      /** Only these enrolments (those with the payment status asked for); none listed is no student. */
      inEnrolmentIds?: readonly string[];
    },
    sort: readonly SortKey<FeeStudentSortField>[],
    limit: number,
    offset: number,
  ): Promise<{ rows: FeeListedStudent[]; total: number }>;

  /**
   * The Institution context for reading one student's fees: an Owner or an Admin of the Institution, a parent for their
   * own child (404 for any other, 403 `CHILD_ACCESS_BLOCKED` for a blocked one). 404 for a student out of reach.
   */
  abstract contextOf(principal: Principal, studentId: string): Promise<InstitutionContext>;

  /**
   * The context of a parent reading a record of their own child's account (404 for any other, 403
   * `CHILD_ACCESS_BLOCKED` for a blocked one). `findEnrolment` finds the enrolment the record belongs to, under the
   * parent's own children only.
   */
  abstract parentContextOfEnrolment(
    principal: Principal,
    findEnrolment: (tx: Tx) => Promise<string | undefined>,
  ): Promise<InstitutionContext>;

  /** Who an enrolment is, for a receipt to name: the student, the class of the enrolment and the section now. */
  abstract describe(tx: Tx, studentEnrolmentId: string): Promise<FeeStudentName | undefined>;

  /** The student's active enrolment in the year, if they have one. */
  abstract enrolmentIn(
    tx: Tx,
    studentId: string,
    academicYearId: string,
  ): Promise<string | undefined>;

  /** The IDs of the student's active enrolments, one for each year they were placed in. */
  abstract enrolmentsOf(tx: Tx, studentId: string): Promise<string[]>;

  /**
   * Who a notice about these enrolments' fees reaches: the students who are active, or who left and still owe, each
   * with the people with a login who guard them. A student nobody can sign in for is left out. With `reachableOnly`,
   * a child whose app access is blocked (the child itself, STU-06, or the Institution's students section) is left out
   * too, as a notice about it would open a screen the parent is refused: the reminders ask for this.
   */
  abstract guardiansOf(
    tx: Tx,
    studentEnrolmentIds: readonly string[],
    reachableOnly?: boolean,
  ): Promise<FeeGuardians[]>;
}
