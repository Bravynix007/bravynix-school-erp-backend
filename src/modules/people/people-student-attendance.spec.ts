import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { Tx } from '../../platform/database/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';
import type { PlacementSpan } from '../attendance/index.js';
import { PeopleStudentAttendance } from './people-student-attendance.js';
import type { StudentReadAccess } from './student-read-access.js';
import type { StudentRepository } from './student.repository.js';

const context = { institutionId: 'inst-1' } as InstitutionContext;
const tx = {} as Tx;

function build() {
  const contextOf = vi.fn<StudentReadAccess['contextOf']>().mockResolvedValue(context);
  const placementSpans = vi.fn<StudentRepository['placementSpans']>().mockResolvedValue([]);
  const access = new PeopleStudentAttendance(
    { contextOf } as unknown as StudentReadAccess,
    { placementSpans } as unknown as StudentRepository,
  );
  return { access, contextOf, placementSpans };
}

describe('PeopleStudentAttendance.contextOf', () => {
  it('gives the context People works out for who may read the student', async () => {
    const t = build();
    const caller = { personId: 'person-1', roleCode: 4 } as Principal;
    expect(await t.access.contextOf(caller, 'student-1')).toBe(context);
    expect(t.contextOf).toHaveBeenCalledWith(caller, 'student-1');
  });
});

describe('PeopleStudentAttendance.placementsOf', () => {
  it('reads where the student sat, as the student repository counts it', async () => {
    const t = build();
    const spans: PlacementSpan[] = [];
    t.placementSpans.mockResolvedValue(spans);
    expect(await t.access.placementsOf(tx, 'student-1', '2026-06-01', '2026-11-30')).toBe(spans);
    expect(t.placementSpans).toHaveBeenCalledWith(tx, 'student-1', '2026-06-01', '2026-11-30');
  });
});
