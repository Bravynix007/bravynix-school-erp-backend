import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { DatabaseService } from '../../platform/database/index.js';
import { ScopeService } from '../../platform/tenancy/index.js';
import { StaffRepository } from './staff.repository.js';
import { StudentRepository } from './student.repository.js';

/** The two numbers of an Institution on the home screen of an Owner or an Admin. */
export interface HomeCountsResource {
  /** Active students. */
  totalStudents: number;
  /** Active teachers and staff whose home is the Institution. */
  teachersAndStaff: number;
}

/**
 * HOME-01 (API design 10.27): how many students and how many teachers and staff an Institution has. Counted, not
 * listed, from the same filters as STU-01 and STF-01.
 */
@Injectable()
export class HomeCounts {
  constructor(
    private readonly database: DatabaseService,
    private readonly students: StudentRepository,
    private readonly staff: StaffRepository,
    private readonly scope: ScopeService,
  ) {}

  /** 404 for an Institution the caller does not reach. */
  async of(principal: Principal, institutionId: string): Promise<HomeCountsResource> {
    const context = await this.scope.requireInstitution(principal, institutionId);
    const institutionIds = [institutionId];
    return this.database.transaction(context.tenant, async (tx) => {
      const [students, staff] = await Promise.all([
        this.students.page(tx, { institutionIds, statuses: [1] }, [], 1, 0),
        this.staff.page(tx, { institutionIds, statuses: [1] }, [], 1, 0),
      ]);
      return { totalStudents: students.total, teachersAndStaff: staff.total };
    });
  }
}
