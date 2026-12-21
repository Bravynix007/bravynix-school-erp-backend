import { RoleCode } from '../../common/auth/roles.js';
import type { TimetableEntryResource } from '../timetable/index.js';
import { diaryLessons, homeQueryErrors, runCards, todaysLessons, weekdayOf } from './home.rules.js';

const entry = (dayOfWeek: number, periodNo: number): TimetableEntryResource =>
  ({
    dayOfWeek,
    timeSlot: { periodNo, label: null, startTime: '08:30', endTime: '09:10' },
    isBreak: false,
    subject: { id: 's', name: 'Maths' },
    teacher: null,
    sectionName: 'A',
    className: '10th',
  }) as unknown as TimetableEntryResource;

describe('weekdayOf', () => {
  it('counts Monday as 1 and Sunday as 7', () => {
    expect(['2026-11-16', '2026-11-17', '2026-11-21', '2026-11-22'].map(weekdayOf)).toEqual([
      1, 2, 6, 7,
    ]);
  });
});

describe('todaysLessons', () => {
  it('keeps the periods of the day, in order', () => {
    const week = [entry(2, 2), entry(1, 1), entry(2, 1), entry(3, 1)];
    expect(todaysLessons(week, '2026-11-17').map((lesson) => lesson.periodNo)).toEqual([1, 2]);
  });

  it('has none on Sunday, the weekly off', () => {
    expect(todaysLessons([entry(1, 1), entry(6, 1)], '2026-11-22')).toEqual([]);
  });
});

const field = (errors: { field: string; code: string }[]) =>
  errors.map((error) => `${error.field}:${error.code}`);

describe('homeQueryErrors', () => {
  it('asks an Owner, an Admin and a teacher for an Institution only', () => {
    for (const role of [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin, RoleCode.TeacherStaff]) {
      expect(field(homeQueryErrors(role, {}))).toEqual(['institutionId:REQUIRED']);
      expect(field(homeQueryErrors(role, { institutionId: 'i' }))).toEqual([]);
      expect(field(homeQueryErrors(role, { institutionId: 'i', studentId: 's' }))).toEqual([
        'studentId:FIELD_NOT_ALLOWED',
      ]);
    }
  });

  it('asks a parent for a child only', () => {
    const parent = RoleCode.StudentParent;
    expect(field(homeQueryErrors(parent, {}))).toEqual(['studentId:REQUIRED']);
    expect(field(homeQueryErrors(parent, { studentId: 's' }))).toEqual([]);
    expect(field(homeQueryErrors(parent, { studentId: 's', institutionId: 'i' }))).toEqual([
      'institutionId:FIELD_NOT_ALLOWED',
    ]);
  });
});

describe('runCards', () => {
  it('turns a card that throws into null and names it, and keeps the others', async () => {
    const seen = vi.fn<(card: string, error: unknown) => void>();
    const outcome = await runCards(
      {
        one: () => Promise.resolve(1),
        broken: () => Promise.reject(new Error('down')),
        none: () => Promise.resolve(null),
        late: async () => {
          await Promise.resolve();
          return 'ok';
        },
      },
      seen,
    );
    expect(outcome).toEqual({
      values: { one: 1, broken: null, none: null, late: 'ok' },
      failed: ['broken'],
    });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen.mock.calls[0]![0]).toBe('broken');
  });

  it('catches a card that throws before it returns a promise', async () => {
    const outcome = await runCards(
      {
        sync: () => {
          throw new Error('sync');
        },
      },
      () => undefined,
    );
    expect(outcome.failed).toEqual(['sync']);
  });
});

const lesson = (dayOfWeek: number, sectionId: string, subjectId: string | null, isBreak = false) =>
  ({
    dayOfWeek,
    sectionId,
    isBreak,
    subject: subjectId === null ? null : { id: subjectId, name: subjectId },
  }) as unknown as TimetableEntryResource;

describe('diaryLessons', () => {
  it('keeps the periods of the day that have a subject, and drops the breaks and the other days', () => {
    const week = [
      lesson(2, 'a', 'maths'),
      lesson(2, 'a', null, true),
      lesson(2, 'b', null),
      lesson(3, 'a', 'science'),
    ];
    expect(diaryLessons(week, '2026-11-17')).toEqual([{ sectionId: 'a', subjectId: 'maths' }]);
  });

  it('has none on Sunday', () => {
    expect(diaryLessons([lesson(1, 'a', 'maths')], '2026-11-22')).toEqual([]);
  });
});
