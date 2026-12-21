import { RoleCode } from '../../common/auth/roles.js';
import { fieldError } from '../../common/validation/field-error.js';
import { FieldErrorCode } from '../../common/http/error-codes.js';
import type { TimetableEntryResource } from '../timetable/index.js';
import type { DiaryEntryResource, DiaryLesson } from '../diary/index.js';

/** How many events the home screen lists (API design 10.27). */
export const UPCOMING_EVENTS = 5;
/** How far ahead the events are looked for, in days. */
export const EVENTS_AHEAD_DAYS = 365;
/** How many recent marks and diary notes the parent's card lists. */
export const RECENT_MARKS = 3;
export const DIARY_NOTES = 5;

/** The names of the cards, as `meta.failedCards` gives them. */
export const CardName = {
  greeting: 'greeting',
  unreadCount: 'unreadCount',
  banners: 'banners',
  upcomingEvents: 'upcomingEvents',
  tiles: 'tiles',
  actionRequired: 'actionRequired',
  recentAdmissions: 'recentAdmissions',
  studentTrend: 'studentTrend',
  weekAttendance: 'weekAttendance',
  admissionsSplit: 'admissionsSplit',
  feesSnapshot: 'feesSnapshot',
  todayTimetable: 'todayTimetable',
  attendanceCard: 'attendanceCard',
  recentDiaryEntries: 'recentDiaryEntries',
  diaryDue: 'diaryDue',
  recentResults: 'recentResults',
  recentMarks: 'recentMarks',
  diaryNotes: 'diaryNotes',
} as const;

/**
 * What a request must name for each role: Owners, Admins and teachers an Institution, a parent their child (400
 * `REQUIRED` for what is missing, `FIELD_NOT_ALLOWED` for what the role does not use).
 */
export function homeQueryErrors(
  role: number | null,
  query: { institutionId?: string; studentId?: string },
) {
  if (role === RoleCode.StudentParent) {
    return [
      ...(query.studentId === undefined ? [fieldError('studentId', FieldErrorCode.REQUIRED)] : []),
      ...(query.institutionId === undefined
        ? []
        : [fieldError('institutionId', FieldErrorCode.FIELD_NOT_ALLOWED)]),
    ];
  }
  return [
    ...(query.institutionId === undefined
      ? [fieldError('institutionId', FieldErrorCode.REQUIRED)]
      : []),
    ...(query.studentId === undefined
      ? []
      : [fieldError('studentId', FieldErrorCode.FIELD_NOT_ALLOWED)]),
  ];
}

/** The day of the week of a date, 1 Monday to 7 Sunday; the timetable has 1 to 6 (Sunday is the weekly off). */
export function weekdayOf(date: string): number {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

/** One period of today's timetable. */
export interface LessonCard {
  periodNo: number;
  label: string | null;
  startTime: string;
  endTime: string;
  isBreak: boolean;
  subject: { id: string; name: string } | null;
  teacher: { id: string; displayName: string } | null;
  sectionName: string | null;
  className: string | null;
}

/** Today's periods from a week, in the order of the day. */
export function todaysLessons(week: readonly TimetableEntryResource[], date: string): LessonCard[] {
  const weekday = weekdayOf(date);
  return week
    .filter((entry) => entry.dayOfWeek === weekday)
    .toSorted((a, b) => a.timeSlot.periodNo - b.timeSlot.periodNo)
    .map((entry) => ({
      periodNo: entry.timeSlot.periodNo,
      label: entry.timeSlot.label,
      startTime: entry.timeSlot.startTime,
      endTime: entry.timeSlot.endTime,
      isBreak: entry.isBreak,
      subject: entry.subject,
      teacher: entry.teacher,
      sectionName: entry.sectionName,
      className: entry.className,
    }));
}

/**
 * The lessons of a day a diary entry could be written for: the periods with a subject, not the breaks. A section and a
 * subject with several periods are one lesson to the diary, which counts them once.
 */
export function diaryLessons(week: readonly TimetableEntryResource[], date: string): DiaryLesson[] {
  const weekday = weekdayOf(date);
  return week
    .filter((entry) => entry.dayOfWeek === weekday && !entry.isBreak && entry.subject !== null)
    .map((entry) => ({ sectionId: entry.sectionId, subjectId: entry.subject!.id }));
}

/** A diary entry as a card of the home screen. */
export interface DiaryCard {
  id: string;
  diaryDate: string;
  subject: { id: string; name: string };
  description: string;
  teacher: { id: string; displayName: string } | null;
  sectionName: string | null;
  className: string | null;
}

export function diaryCard(entry: DiaryEntryResource): DiaryCard {
  return {
    id: entry.id,
    diaryDate: entry.diaryDate,
    subject: entry.subject,
    description: entry.description,
    teacher: entry.teacher,
    sectionName: entry.sectionName,
    className: entry.className,
  };
}

/** The outcome of computing every card: the values of the ones that worked, and the names of the ones that did not. */
export interface CardOutcome {
  values: Record<string, unknown>;
  failed: string[];
}

/**
 * Computes every card on its own and at once: one that throws comes back `null` and is named in `failed`, and the
 * others still load (API design 10.27). What a card has no answer for (a teacher who leads no section) is a `null` it
 * returns itself, and is not a failure. `onFailure` sees each error so it can be logged.
 */
export async function runCards(
  cards: Readonly<Record<string, () => Promise<unknown>>>,
  onFailure: (card: string, error: unknown) => void,
): Promise<CardOutcome> {
  const names = Object.keys(cards);
  const settled = await Promise.allSettled(names.map(async (name) => cards[name]!()));
  const values: Record<string, unknown> = {};
  const failed: string[] = [];
  settled.forEach((result, index) => {
    const name = names[index]!;
    if (result.status === 'fulfilled') {
      values[name] = result.value;
    } else {
      values[name] = null;
      failed.push(name);
      onFailure(name, result.reason);
    }
  });
  return { values, failed };
}
