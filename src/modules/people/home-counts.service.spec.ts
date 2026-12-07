import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { ScopeService } from '../../platform/tenancy/index.js';
import { HomeCounts } from './home-counts.service.js';
import type { StaffRepository } from './staff.repository.js';
import type { StudentRepository } from './student.repository.js';

describe('HomeCounts.of', () => {
  it('counts the active students and the active staff of the Institution', async () => {
    const database = {
      transaction: vi
        .fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>()
        .mockImplementation((_tenant: unknown, work: (tx: Tx) => unknown) => work({} as Tx)),
    };
    const students = {
      page: vi.fn<StudentRepository['page']>().mockResolvedValue({ rows: [], total: 41 }),
    };
    const staff = {
      page: vi.fn<StaffRepository['page']>().mockResolvedValue({ rows: [], total: 6 }),
    };
    const scope = {
      requireInstitution: vi
        .fn<ScopeService['requireInstitution']>()
        .mockResolvedValue({ institutionId: 'i', societyId: 's', tenant: {} }),
    };
    const counts = new HomeCounts(
      database as unknown as DatabaseService,
      students as unknown as StudentRepository,
      staff as unknown as StaffRepository,
      scope as unknown as ScopeService,
    );
    expect(await counts.of({} as Principal, 'i')).toEqual({
      totalStudents: 41,
      teachersAndStaff: 6,
    });
    expect(students.page).toHaveBeenCalledWith(
      expect.anything(),
      { institutionIds: ['i'], statuses: [1] },
      [],
      1,
      0,
    );
    expect(staff.page).toHaveBeenCalledWith(
      expect.anything(),
      { institutionIds: ['i'], statuses: [1] },
      [],
      1,
      0,
    );
  });
});
