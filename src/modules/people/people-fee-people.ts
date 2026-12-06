import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { SortKey } from '../../common/pagination/pagination.js';
import type { Tx } from '../../platform/database/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';
import {
  FeePeople,
  type FeeListedStudent,
  type FeeStudentName,
  type FeeStudent,
  type FeeStudentSortField,
} from '../fees/index.js';
import { ChildAccess } from './child-access.js';
import { StudentReadAccess } from './student-read-access.js';
import { StudentRepository } from './student.repository.js';

/** What People tells Fees (`FeePeople`): which students a class or section bills, who they are, and who may read. */
@Injectable()
export class PeopleFeePeople extends FeePeople {
  constructor(
    private readonly students: StudentRepository,
    private readonly access: StudentReadAccess,
    private readonly children: ChildAccess,
  ) {
    super();
  }

  billable(
    tx: Tx,
    academicYearId: string,
    classId: string,
    sectionId?: string,
    withLeft = false,
  ): Promise<FeeStudent[]> {
    return this.students.billable(tx, academicYearId, classId, sectionId, withLeft);
  }

  async page(
    tx: Tx,
    filter: {
      institutionId: string;
      academicYearId: string;
      classId: string;
      sectionId?: string;
      q?: string;
    },
    sort: readonly SortKey<FeeStudentSortField>[],
    limit: number,
    offset: number,
  ): Promise<{ rows: FeeListedStudent[]; total: number }> {
    const { rows, total } = await this.students.page(
      tx,
      {
        q: filter.q,
        institutionIds: [filter.institutionId],
        statuses: [1],
        academicYearId: filter.academicYearId,
        classId: filter.classId,
        sectionId: filter.sectionId,
      },
      sort,
      limit,
      offset,
    );
    return {
      rows: rows.map((row) => ({
        studentEnrolmentId: row.enrolment_id,
        studentId: row.id,
        sectionId: row.section_id,
        firstName: row.first_name,
        lastName: row.last_name,
        admissionNo: row.admission_no,
        rollNumber: row.roll_number,
      })),
      total,
    };
  }

  contextOf(principal: Principal, studentId: string): Promise<InstitutionContext> {
    return this.access.contextOf(principal, studentId);
  }

  parentContextOfEnrolment(
    principal: Principal,
    findEnrolment: (tx: Tx) => Promise<string | undefined>,
  ): Promise<InstitutionContext> {
    return this.children.ofRecord(principal, async (tx) => {
      const enrolmentId = await findEnrolment(tx);
      return enrolmentId === undefined
        ? undefined
        : this.students.studentOfEnrolment(tx, enrolmentId);
    });
  }

  describe(tx: Tx, studentEnrolmentId: string): Promise<FeeStudentName | undefined> {
    return this.students.describeEnrolment(tx, studentEnrolmentId);
  }

  enrolmentIn(tx: Tx, studentId: string, academicYearId: string): Promise<string | undefined> {
    return this.students.enrolmentIn(tx, studentId, academicYearId);
  }
}
