import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { Tx } from '../../platform/database/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';
import { StudentAttendanceAccess, type PlacementSpan } from '../attendance/index.js';
import { StudentReadAccess } from './student-read-access.js';
import { StudentRepository } from './student.repository.js';

/** What People tells Attendance (`StudentAttendanceAccess`): who may read a student's calendar, and where they sat. */
@Injectable()
export class PeopleStudentAttendance extends StudentAttendanceAccess {
  constructor(
    private readonly access: StudentReadAccess,
    private readonly students: StudentRepository,
  ) {
    super();
  }

  contextOf(principal: Principal, studentId: string): Promise<InstitutionContext> {
    return this.access.contextOf(principal, studentId);
  }

  placementsOf(tx: Tx, studentId: string, from: string, to: string): Promise<PlacementSpan[]> {
    return this.students.placementSpans(tx, studentId, from, to);
  }
}
