import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import type { Clock } from '../../common/time/clock.js';
import type { ChildContexts } from '../../platform/tenancy/index.js';
import type { StudentCalendarService } from '../attendance/index.js';
import type { DiaryService } from '../diary/index.js';
import type { EventService } from '../events/index.js';
import type { ExamService, StudentResultService } from '../exams/index.js';
import type { FeeReadService } from '../fees/index.js';
import type { AchievementService } from '../people/index.js';
import type { TimetableEntryService } from '../timetable/index.js';
import { ChildSummaryService } from './child-summary.service.js';

/** Any read the service makes: the test says what each answers. */
type Reader = (...args: never[]) => Promise<unknown>;

const parent = { personId: 'parent-1', roleCode: 5 } as Principal;
const STUDENT = 'child-1';

/** Every reader answers with what its API does for this child on Tuesday 2026-11-17. */
function build() {
  const of = vi.fn<Reader>().mockResolvedValue({});
  const namesOf = vi
    .fn<Reader>()
    .mockResolvedValue({ firstName: 'Aarav', lastName: 'Sharma', className: '7th' });
  const calendar = vi.fn<Reader>().mockResolvedValue({
    month: '2026-11',
    summary: { absentDays: 2, attendancePercentage: 88.5 },
    yearToDate: { attendancePercentage: 93 },
    days: [{ date: '2026-11-17', dayStatus: 'present' }],
  });
  const results = vi.fn<Reader>().mockResolvedValue({
    results: ['Old', 'A', 'B', 'C'].map((name, i) => ({
      exam: { name },
      publishedAt: name === 'B' ? null : '2026-11-01T00:00:00Z',
      totalObtained: 10 + i,
      totalMax: 20,
      percentage: 50,
      gradeName: null,
      isPassed: true,
      subjects: [{ subject: 'Maths', maxMarks: 20, obtainedMarks: 10 + i, isAbsent: false }],
    })),
  });
  const exams = vi.fn<Reader>().mockResolvedValue(
    ApiResult.list(
      [
        { name: 'Late', startDate: '2026-12-10', endDate: '2026-12-12', datesheetPublishedAt: 'x' },
        { name: 'Soon', startDate: '2026-11-20', endDate: '2026-11-22', datesheetPublishedAt: 'x' },
        {
          name: 'No sheet',
          startDate: '2026-11-19',
          endDate: '2026-11-19',
          datesheetPublishedAt: null,
        },
        { name: 'Past', startDate: '2026-11-01', endDate: '2026-11-05', datesheetPublishedAt: 'x' },
      ],
      null,
    ),
  );
  const diary = vi
    .fn<Reader>()
    .mockImplementation((_p: Principal, query: { date: string }) =>
      Promise.resolve(
        ApiResult.list(
          query.date === '2026-11-17'
            ? [{ diaryDate: query.date, subject: { name: 'Maths' }, description: 'Page 4' }]
            : [],
          null,
        ),
      ),
    );
  const fees = vi.fn<Reader>().mockResolvedValue(
    ApiResult.ok({
      summary: { totalPayableAmount: '100.00', paidAmount: '40.00', balanceAmount: '60.00' },
      instalments: [
        {
          instalmentNo: 1,
          dueDate: '2026-12-01',
          amountDue: '60.00',
          amountPaid: '0.00',
          status: 'upcoming',
        },
      ],
    }),
  );
  const timetable = vi.fn<Reader>().mockResolvedValue(
    ApiResult.list(
      [
        {
          dayOfWeek: 2,
          isBreak: false,
          subject: { name: 'Science' },
          timeSlot: { startTime: '09:20', endTime: '10:00' },
        },
        {
          dayOfWeek: 2,
          isBreak: false,
          subject: { name: 'Maths' },
          timeSlot: { startTime: '08:30', endTime: '09:10' },
        },
        {
          dayOfWeek: 2,
          isBreak: true,
          subject: null,
          timeSlot: { startTime: '09:10', endTime: '09:20' },
        },
        {
          dayOfWeek: 1,
          isBreak: false,
          subject: null,
          timeSlot: { startTime: '08:30', endTime: '09:10' },
        },
      ],
      null,
    ),
  );
  const events = vi.fn<Reader>().mockResolvedValue(
    ApiResult.list(
      Array.from({ length: 7 }, (_, i) => ({
        title: `Event ${i}`,
        startDate: '2026-11-20',
        endDate: '2026-11-20',
        isHoliday: i === 0,
      })),
      null,
    ),
  );
  const stars = vi.fn<Reader>().mockResolvedValue({
    stars: { total: 4, silver: 2, gold: 1, platinum: 1 },
    achievements: [1, 2, 3, 4].map((tier) => ({
      tier: tier % 3,
      description: `Aarav won ${tier}`,
      createdAt: '2026-11-10T08:00:00.000Z',
    })),
  });
  const service = new ChildSummaryService(
    { of, namesOf } as unknown as ChildContexts,
    { month: calendar } as unknown as StudentCalendarService,
    { read: results } as unknown as StudentResultService,
    { list: exams } as unknown as ExamService,
    { list: diary } as unknown as DiaryService,
    { accountOf: fees } as unknown as FeeReadService,
    { list: timetable } as unknown as TimetableEntryService,
    { list: events } as unknown as EventService,
    { list: stars } as unknown as AchievementService,
    { todayIst: () => '2026-11-17' } as unknown as Clock,
  );
  return { service, of, namesOf, calendar, results, exams, diary, fees, timetable, events, stars };
}

describe('ChildSummaryService', () => {
  it('reads the seven sources of the child through the services the parent’s own screens use', async () => {
    const { service, of, calendar, diary, events } = build();
    const facts = await service.factsOf(parent, STUDENT);
    expect(of).toHaveBeenCalledWith(parent, STUDENT);
    expect(calendar).toHaveBeenCalledWith(parent, STUDENT, { month: '2026-11' });
    expect(diary).toHaveBeenCalledTimes(3);
    expect(events).toHaveBeenCalledWith(parent, {
      studentId: STUDENT,
      from: '2026-11-17',
      to: '2026-12-17',
    });
    expect(facts.today).toBe('2026-11-17');
    expect(facts.className).toBe('7th');
    expect(facts.attendance).toEqual({
      todayStatus: 'present',
      month: '2026-11',
      monthPercentage: 88.5,
      yearPercentage: 93,
      absentDaysThisMonth: 2,
    });
  });

  it('takes a name written into the class name out of it, as out of everything else', async () => {
    const { service, namesOf } = build();
    namesOf.mockResolvedValue({
      firstName: 'Aarav',
      lastName: 'Sharma',
      className: '7th Aarav Sharma',
    });
    expect((await service.factsOf(parent, STUDENT)).className).not.toContain('Aarav');
  });

  it('takes today’s status from today’s day of the calendar, not from the first day of the month', async () => {
    const { service, calendar } = build();
    calendar.mockResolvedValue({
      month: '2026-11',
      summary: { absentDays: 1, attendancePercentage: 90 },
      yearToDate: { attendancePercentage: 93 },
      days: [
        { date: '2026-11-01', dayStatus: 'absent' },
        { date: '2026-11-17', dayStatus: 'late' },
      ],
    });
    expect((await service.factsOf(parent, STUDENT)).attendance!.todayStatus).toBe('late');
    calendar.mockResolvedValue({
      month: '2026-11',
      summary: { absentDays: 1, attendancePercentage: 90 },
      yearToDate: { attendancePercentage: 93 },
      days: [{ date: '2026-11-01', dayStatus: 'absent' }],
    });
    expect((await service.factsOf(parent, STUDENT)).attendance!.todayStatus).toBe('not_marked');
  });

  it('dates a star by the India day it was given, not by the UTC day', async () => {
    const { service, stars } = build();
    // 20:00 UTC on 10 November is 01:30 in India on the 11th.
    stars.mockResolvedValue({
      stars: { total: 1, silver: 1, gold: 0, platinum: 0 },
      achievements: [
        { tier: 1, description: 'Won', createdAt: '2026-11-10T20:00:00.000Z' },
        { tier: 2, description: 'Won', createdAt: '2026-11-10T08:00:00.000Z' },
      ],
    });
    const { stars: facts } = await service.factsOf(parent, STUDENT);
    expect(facts!.recent.map((star) => star.date)).toEqual(['2026-11-11', '2026-11-10']);
  });

  it('keeps the three latest published results, newest first, with their papers', async () => {
    const { service } = build();
    const { results } = await service.factsOf(parent, STUDENT);
    expect(results!.map((r) => r.exam)).toEqual(['C', 'A', 'Old']);
    expect(results![0]!.subjects).toEqual([
      { subject: 'Maths', obtained: 13, max: 20, absent: false },
    ]);
  });

  it('keeps the exams still to come with a published datesheet, earliest first', async () => {
    const { service } = build();
    expect((await service.factsOf(parent, STUDENT)).upcomingExams!.map((e) => e.name)).toEqual([
      'Soon',
      'Late',
    ]);
  });

  it('reads the diary of today and the two days before', async () => {
    const { service, diary } = build();
    const { homework } = await service.factsOf(parent, STUDENT);
    expect(
      (diary.mock.calls as unknown as [Principal, { date: string }][]).map(
        ([, query]) => query.date,
      ),
    ).toEqual(['2026-11-17', '2026-11-16', '2026-11-15']);
    expect(homework).toEqual([{ date: '2026-11-17', subject: 'Maths', description: 'Page 4' }]);
  });

  it('leaves the child’s name and contact details out of the homework and the event titles', async () => {
    const { service, diary, events } = build();
    diary.mockResolvedValue(
      ApiResult.list(
        [
          {
            diaryDate: '2026-11-17',
            subject: { name: 'English' },
            description: 'Aarav Sharma to read page 4; call 98450 12345 or ask Ravi sir',
          },
        ],
        null,
      ),
    );
    events.mockResolvedValue(
      ApiResult.list(
        [
          {
            title: 'Prize day for Aarav',
            startDate: '2026-11-20',
            endDate: '2026-11-20',
            isHoliday: false,
          },
        ],
        null,
      ),
    );
    const facts = await service.factsOf(parent, STUDENT);
    expect(facts.homework![0]!.description).toBe(
      'the student to read page 4; call or ask a teacher',
    );
    expect(facts.events![0]!.title).toBe('Prize day for the student');
  });

  it('gives the fees as billed, or as not billed when no structure applies', async () => {
    const { service, fees } = build();
    expect((await service.factsOf(parent, STUDENT)).fees).toEqual({
      billed: true,
      totalPayable: '100.00',
      paid: '40.00',
      balance: '60.00',
      instalments: [{ no: 1, dueDate: '2026-12-01', amountDue: '60.00', status: 'upcoming' }],
    });
    fees.mockResolvedValue(ApiResult.ok(null));
    expect((await service.factsOf(parent, STUDENT)).fees!.billed).toBe(false);
  });

  it('lists the lessons of each day in time order, without breaks and empty periods', async () => {
    const { service } = build();
    expect((await service.factsOf(parent, STUDENT)).timetable).toEqual([
      {
        dayOfWeek: 2,
        periods: [
          { start: '08:30', end: '09:10', subject: 'Maths' },
          { start: '09:20', end: '10:00', subject: 'Science' },
        ],
      },
    ]);
  });

  it('keeps five events, and the three latest stars with the counts', async () => {
    const { service } = build();
    const facts = await service.factsOf(parent, STUDENT);
    expect(facts.events).toHaveLength(5);
    expect(facts.events![0]).toEqual({
      title: 'Event 0',
      startDate: '2026-11-20',
      endDate: '2026-11-20',
      holiday: true,
    });
    expect(facts.stars).toMatchObject({ total: 4, silver: 2, gold: 1, platinum: 1 });
    expect(facts.stars!.recent).toHaveLength(3);
    expect(facts.stars!.recent[0]).toEqual({ tier: 1, date: '2026-11-10' });
    expect(JSON.stringify(facts)).not.toContain('Aarav');
  });

  it('leaves a source it cannot read as null and still answers with the rest', async () => {
    const { service, calendar, fees } = build();
    calendar.mockRejectedValue(AppException.notFound());
    fees.mockRejectedValue(new Error('database down'));
    const facts = await service.factsOf(parent, STUDENT);
    expect(facts.attendance).toBeNull();
    expect(facts.fees).toBeNull();
    expect(facts.results).not.toBeNull();
  });

  it('refuses a child that is not the parent’s before reading anything', async () => {
    const { service, of, calendar } = build();
    of.mockRejectedValue(AppException.notFound());
    await expect(service.factsOf(parent, STUDENT)).rejects.toMatchObject({ status: 404 });
    expect(calendar).not.toHaveBeenCalled();
  });
});
