import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { FixedClock } from '../../common/time/clock.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { ScopeService } from '../../platform/tenancy/index.js';
import { HomeCounts } from './home-counts.service.js';
import type { StaffRepository } from './staff.repository.js';
import type { StudentRepository } from './student.repository.js';

function build() {
  const database = {
    transaction: vi
      .fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>()
      .mockImplementation((_tenant: unknown, work: (tx: Tx) => unknown) => work({} as Tx)),
  };
  const students = {
    page: vi.fn<StudentRepository['page']>().mockResolvedValue({ rows: [], total: 41 }),
    countOnDays: vi.fn<StudentRepository['countOnDays']>().mockResolvedValue([]),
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
    new FixedClock(new Date('2026-11-17T05:00:00.000Z')),
  );
  return { counts, students, staff, scope };
}

describe('HomeCounts.of', () => {
  it('counts the active students and the active staff of the Institution', async () => {
    const { counts, students, staff } = build();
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

describe('HomeCounts.studentTrend', () => {
  it('reads the roll on eight days a week apart, today last, and pairs them', async () => {
    const { counts, students } = build();
    students.countOnDays.mockResolvedValue([30, 31, 33, 33, 35, 38, 40, 41]);
    const trend = await counts.studentTrend({} as Principal, 'i');
    expect(students.countOnDays).toHaveBeenCalledWith(
      expect.anything(),
      'i',
      [
        '2026-09-29',
        '2026-10-06',
        '2026-10-13',
        '2026-10-20',
        '2026-10-27',
        '2026-11-03',
        '2026-11-10',
        '2026-11-17',
      ],
      '2026-11-17',
    );
    expect(trend).toHaveLength(8);
    expect(trend[0]).toEqual({ date: '2026-09-29', students: 30 });
    expect(trend.at(-1)).toEqual({ date: '2026-11-17', students: 41 });
  });

  it('is not read for an Institution the caller does not reach', async () => {
    const { counts, students, scope } = build();
    scope.requireInstitution.mockRejectedValue(AppException.notFound());
    await expect(counts.studentTrend({} as Principal, 'i')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(students.countOnDays).not.toHaveBeenCalled();
  });
});
