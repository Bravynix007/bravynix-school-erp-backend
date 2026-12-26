import type { Tx } from '../../platform/database/index.js';
import type { GrantDirectory } from '../../platform/identity/index.js';
import type { ClassDirectory } from '../academic-setup/index.js';
import { PeopleEventPeople } from './people-event-people.js';
import type { StaffRepository } from './staff.repository.js';
import type { StudentRepository } from './student.repository.js';

const tx = {} as Tx;

function build() {
  const adminIdsOf = vi
    .fn<GrantDirectory['adminIdsOf']>()
    .mockResolvedValue(['owner-1', 'admin-1']);
  const activeUserIds = vi
    .fn<StaffRepository['activeUserIds']>()
    .mockResolvedValue(['teacher-1', 'admin-1']);
  const guardianUserIds = vi
    .fn<StudentRepository['guardianUserIds']>()
    .mockResolvedValue(['parent-1']);
  const placementSpans = vi.fn<StudentRepository['placementSpans']>();
  const ofPredefined = vi
    .fn<ClassDirectory['ofPredefined']>()
    .mockResolvedValue(new Set(['class-1']));
  const people = new PeopleEventPeople(
    { adminIdsOf } as unknown as GrantDirectory,
    { activeUserIds } as unknown as StaffRepository,
    { guardianUserIds, placementSpans } as unknown as StudentRepository,
    { ofPredefined } as unknown as ClassDirectory,
  );
  return {
    people,
    adminIdsOf,
    activeUserIds,
    guardianUserIds,
    placementSpans,
    ofPredefined,
  };
}

const days = { from: '2026-11-17', to: '2026-11-18' };

describe('PeopleEventPeople', () => {
  it('names the Owners, the Admins and the Teachers and Staff of the Institution, each person once', async () => {
    const t = build();
    expect(await t.people.staffUserIds(tx, 'society-1', 'inst-1')).toEqual([
      'owner-1',
      'admin-1',
      'teacher-1',
    ]);
    expect(t.adminIdsOf).toHaveBeenCalledWith('society-1', 'inst-1', tx);
    expect(t.activeUserIds).toHaveBeenCalledWith(tx, 'inst-1');
  });

  it('names the guardians of the Institution, with no class limit for no predefined classes', async () => {
    const t = build();
    expect(await t.people.parentUserIds(tx, 'inst-1', [], days)).toEqual(['parent-1']);
    expect(t.ofPredefined).not.toHaveBeenCalled();
    expect(t.guardianUserIds).toHaveBeenCalledWith(tx, 'inst-1', null);
  });

  it('limits the guardians to the classes made from the predefined classes', async () => {
    const t = build();
    await t.people.parentUserIds(tx, null, ['p-1'], days);
    expect(t.ofPredefined).toHaveBeenCalledWith(tx, ['p-1']);
    expect(t.guardianUserIds).toHaveBeenCalledWith(tx, null, {
      classIds: new Set(['class-1']),
      ...days,
    });
  });

  it('tells where a child sat on the days asked about', async () => {
    const t = build();
    const spans = [{ classId: 'class-1', startDate: '2026-06-01', endDate: null }];
    t.placementSpans.mockResolvedValue(spans as never);
    expect(await t.people.childPlaces(tx, 'student-1', days)).toBe(spans);
    expect(t.placementSpans).toHaveBeenCalledWith(tx, 'student-1', days.from, days.to);
  });

  it('names who loses a deleted holiday: everyone it kept at home', async () => {
    const t = build();
    const before = { institutionId: 'inst-1', predefinedClassIds: ['p-1'], days };
    expect(await t.people.parentsLosingHoliday(tx, before, null)).toEqual(['parent-1']);
    expect(t.guardianUserIds).toHaveBeenCalledWith(
      tx,
      'inst-1',
      { classIds: new Set(['class-1']), ...days },
      false,
      null,
    );
  });

  it('leaves out the students the changed holiday still keeps at home', async () => {
    const t = build();
    const later = { from: '2026-11-20', to: '2026-11-20' };
    await t.people.parentsLosingHoliday(
      tx,
      { institutionId: null, predefinedClassIds: [], days },
      { institutionId: 'inst-1', predefinedClassIds: ['p-1'], days: later },
    );
    expect(t.guardianUserIds).toHaveBeenCalledWith(tx, null, null, false, {
      institutionId: 'inst-1',
      placed: { classIds: new Set(['class-1']), ...later },
    });
  });
});
