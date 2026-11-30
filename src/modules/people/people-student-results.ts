import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { Tx } from '../../platform/database/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';
import { StudentResultAccess } from '../exams/index.js';
import { StudentReadAccess } from './student-read-access.js';
import { StudentRepository } from './student.repository.js';

/** What People tells Exams (`StudentResultAccess`): who may read a student's results, and which enrolment is theirs. */
@Injectable()
export class PeopleStudentResults extends StudentResultAccess {
  constructor(
    private readonly access: StudentReadAccess,
    private readonly students: StudentRepository,
  ) {
    super();
  }

  contextOf(principal: Principal, studentId: string): Promise<InstitutionContext> {
    return this.access.contextOf(principal, studentId);
  }

  enrolmentIn(tx: Tx, studentId: string, academicYearId: string): Promise<string | undefined> {
    return this.students.enrolmentIn(tx, studentId, academicYearId);
  }
}
