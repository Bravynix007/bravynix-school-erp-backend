import { Injectable } from '@nestjs/common';
import type { Tx } from '../../platform/database/index.js';
import { FeePeople, type FeeStudent } from '../fees/index.js';
import { StudentRepository } from './student.repository.js';

/** What People tells Fees (`FeePeople`): which students a class or section bills. */
@Injectable()
export class PeopleFeePeople extends FeePeople {
  constructor(private readonly students: StudentRepository) {
    super();
  }

  billable(
    tx: Tx,
    academicYearId: string,
    classId: string,
    sectionId?: string,
  ): Promise<FeeStudent[]> {
    return this.students.billable(tx, academicYearId, classId, sectionId);
  }
}
