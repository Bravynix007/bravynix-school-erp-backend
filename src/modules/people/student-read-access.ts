import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { AppException } from '../../common/http/app-exception.js';
import { DatabaseService } from '../../platform/database/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';
import { StudentClassroomService } from './student-classroom.service.js';
import { StudentContext } from './student-context.js';
import { StudentRepository } from './student.repository.js';

/**
 * Who may read what is kept about one student for another module (a calendar, a report card), and in which context:
 * an Owner or an Admin of the student's Institution, a teacher or staff member for a student of their own sections this
 * year (403 `NOT_ASSIGNED`), a parent for their own child (404 for any other, 403 `CHILD_ACCESS_BLOCKED` for a blocked
 * one). 404 for a student out of reach. The one place this is said, for every module that asks People about a student.
 */
@Injectable()
export class StudentReadAccess {
  constructor(
    private readonly database: DatabaseService,
    private readonly students: StudentRepository,
    private readonly context: StudentContext,
    private readonly classroom: StudentClassroomService,
  ) {}

  async contextOf(principal: Principal, studentId: string): Promise<InstitutionContext> {
    const context = await this.context.of(principal, studentId);
    if (principal.roleCode === RoleCode.TeacherStaff) {
      await this.database.transaction(context.tenant, async (tx) => {
        const row = await this.students.find(tx, studentId);
        if (!row) throw AppException.notFound();
        await this.classroom.ownPlacement(tx, principal, context.institutionId, row);
      });
    }
    return context;
  }
}
