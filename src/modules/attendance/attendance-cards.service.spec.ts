import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { FixedClock } from '../../common/time/clock.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { ScopeService } from '../../platform/tenancy/index.js';
import type { StaffDirectory, TeachingStaff } from '../academic-setup/index.js';
import { AttendanceCards } from './attendance-cards.service.js';
import type { AttendanceRepository } from './attendance.repository.js';
import type { AttendanceService } from './attendance.service.js';
import type { StudentCalendarService } from './student-calendar.service.js';

const INSTITUTION = 'institution-1';
const principal = { personId: 'person-1' } as Principal;

function build(own: { staffMemberId: string; homeInstitutionId: string } | undefined) {
  const scope = {
    requireInstitution: vi
      .fn<ScopeService['requireInstitution']>()
      .mockResolvedValue({ institutionId: INSTITUTION, societyId: 's', tenant: {} }),
  };
  const database = {
    transaction: vi
      .fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>()
      .mockImplementation((_tenant: unknown, work: (tx: Tx) => unknown) => work({} as Tx)),
  };
  const teaching = {
    ownSectionIds: vi
      .fn<TeachingStaff['ownSectionIds']>()
      .mockResolvedValue(new Set(['section-b', 'section-a'])),
    classTeachers: vi.fn<TeachingStaff['classTeachers']>().mockResolvedValue(
      new Map([
        ['section-a', { staffMemberId: 'someone-else', firstName: 'X', lastName: null }],
        ['section-b', { staffMemberId: 'staff-1', firstName: 'Y', lastName: null }],
      ]),
    ),
  };
  const staff = { ownRecord: vi.fn<StaffDirectory['ownRecord']>().mockResolvedValue(own) };
  const attendance = {
    rosterOf: vi.fn<AttendanceService['rosterOf']>().mockResolvedValue({
      section: { id: 'section-b', displayName: 'B', classId: 'c', className: '10th' },
      date: '2026-11-17',
      isHoliday: false,
      holidayTitle: null,
      canMark: true,
      existingSession: null,
      students: [{ attendanceStatus: 1 }, { attendanceStatus: 2 }, { attendanceStatus: 1 }],
    } as never),
  };
  const calendar = {
    month: vi.fn<StudentCalendarService['month']>(),
    recentDays: vi.fn<StudentCalendarService['recentDays']>().mockResolvedValue([]),
  };
  const registers = { dayTotals: vi.fn<AttendanceRepository['dayTotals']>().mockResolvedValue([]) };
  const cards = new AttendanceCards(
    database as unknown as DatabaseService,
    scope as unknown as ScopeService,
    teaching as unknown as TeachingStaff,
    staff as unknown as StaffDirectory,
    attendance as unknown as AttendanceService,
    calendar as unknown as StudentCalendarService,
    registers as unknown as AttendanceRepository,
    new FixedClock(new Date('2026-11-17T05:00:00.000Z')),
  );
  return { cards, attendance, calendar, teaching, registers, scope };
}

describe('AttendanceCards.ofClassTeacher', () => {
  it('counts the section the teacher leads today', async () => {
    const { cards, attendance } = build({
      staffMemberId: 'staff-1',
      homeInstitutionId: INSTITUTION,
    });
    expect(await cards.ofClassTeacher(principal, INSTITUTION)).toEqual({
      section: { id: 'section-b', name: 'B', className: '10th' },
      date: '2026-11-17',
      isHoliday: false,
      holidayTitle: null,
      rosterCount: 3,
      presentCount: 2,
      isSubmitted: false,
      canMark: true,
    });
    expect(attendance.rosterOf).toHaveBeenCalledWith(principal, {
      sectionId: 'section-b',
      date: '2026-11-17',
    });
  });

  it('has no card for a teacher who leads no section, who has no staff record or is away from home', async () => {
    const lead = build({ staffMemberId: 'nobody', homeInstitutionId: INSTITUTION });
    expect(await lead.cards.ofClassTeacher(principal, INSTITUTION)).toBeNull();
    const away = build({ staffMemberId: 'staff-1', homeInstitutionId: 'elsewhere' });
    expect(await away.cards.ofClassTeacher(principal, INSTITUTION)).toBeNull();
    const none = build(undefined);
    expect(await none.cards.ofClassTeacher(principal, INSTITUTION)).toBeNull();
    expect(none.attendance.rosterOf).not.toHaveBeenCalled();
  });
});

describe('AttendanceCards.ofStudent', () => {
  it('tells today and the month of the child', async () => {
    const { cards, calendar } = build(undefined);
    calendar.month.mockResolvedValue({
      month: '2026-11',
      summary: { attendancePercentage: 92.5 },
      days: [
        { date: '2026-11-16', dayStatus: 'absent', holidayTitle: null },
        { date: '2026-11-17', dayStatus: 'present', holidayTitle: null },
      ],
    } as never);
    calendar.recentDays.mockResolvedValue([
      { date: '2026-11-16', status: 'absent' },
      { date: '2026-11-17', status: 'present' },
    ]);
    expect(await cards.ofStudent(principal, 'student-1')).toEqual({
      date: '2026-11-17',
      todayStatus: 'present',
      holidayTitle: null,
      month: '2026-11',
      monthPercentage: 92.5,
      recentDays: [
        { date: '2026-11-16', status: 'absent' },
        { date: '2026-11-17', status: 'present' },
      ],
    });
    expect(calendar.month).toHaveBeenCalledWith(principal, 'student-1', { month: '2026-11' });
    expect(calendar.recentDays).toHaveBeenCalledWith(principal, 'student-1', 14);
  });

  it('draws the card without the strip when today is outside the year, and fails on any other refusal', async () => {
    const { cards, calendar } = build(undefined);
    calendar.month.mockResolvedValue({
      month: '2026-11',
      summary: { attendancePercentage: 90 },
      days: [],
    } as never);
    calendar.recentDays.mockRejectedValueOnce(
      new AppException(422, ErrorCode.OUTSIDE_ACADEMIC_YEAR),
    );
    expect(await cards.ofStudent(principal, 's')).toMatchObject({ recentDays: [] });
    calendar.recentDays.mockRejectedValueOnce(AppException.notFound());
    await expect(cards.ofStudent(principal, 's')).rejects.toBeInstanceOf(AppException);
  });

  it('shows not marked when the month has no such day, and no card outside the academic year', async () => {
    const { cards, calendar } = build(undefined);
    calendar.month.mockResolvedValueOnce({
      month: '2026-11',
      summary: { attendancePercentage: null },
      days: [],
    } as never);
    expect(await cards.ofStudent(principal, 's')).toMatchObject({ todayStatus: 'not_marked' });
    calendar.month.mockRejectedValueOnce(new AppException(422, ErrorCode.OUTSIDE_ACADEMIC_YEAR));
    expect(await cards.ofStudent(principal, 's')).toBeNull();
    calendar.month.mockRejectedValueOnce(AppException.notFound());
    await expect(cards.ofStudent(principal, 's')).rejects.toBeInstanceOf(AppException);
  });
});

describe('AttendanceCards.ofInstitutionWeek', () => {
  it('reads the fortnight ending today for the Institution and tells the week', async () => {
    const { cards, registers, scope } = build(undefined);
    registers.dayTotals.mockResolvedValue([
      { date: '2026-11-16', roster: 200, attended: 190 },
      { date: '2026-11-17', roster: 200, attended: 180 },
    ]);
    const card = await cards.ofInstitutionWeek(principal, INSTITUTION);
    expect(scope.requireInstitution).toHaveBeenCalledWith(principal, INSTITUTION);
    expect(registers.dayTotals).toHaveBeenCalledWith({}, INSTITUTION, '2026-11-04', '2026-11-17');
    expect(card.days).toHaveLength(7);
    expect(card.days.at(-1)).toEqual({ date: '2026-11-17', percentage: 90 });
    expect(card.weekPercentage).toBe(92.5);
    expect(card.previousWeekPercentage).toBeNull();
  });

  it('is not drawn for an Institution the caller does not reach', async () => {
    const { cards, scope, registers } = build(undefined);
    scope.requireInstitution.mockRejectedValue(AppException.notFound());
    await expect(cards.ofInstitutionWeek(principal, INSTITUTION)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(registers.dayTotals).not.toHaveBeenCalled();
  });
});
