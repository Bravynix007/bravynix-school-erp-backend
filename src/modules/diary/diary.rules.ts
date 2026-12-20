import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { addDays } from '../../common/time/calendar-days.js';
import type { YearSpan } from '../academic-setup/index.js';

/** How many days back an entry may be dated (PRD 7.9, DDD 9.7). */
export const MAX_BACKDATE_DAYS = 7;

/** The longest description (DDD 9.7). */
export const MAX_DESCRIPTION_LENGTH = 2000;

const refuse = (code: string): never => {
  throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, code);
};

/**
 * The date rules of an entry, in their order (API design 10.14a): the day has not to come (422 `DATE_IN_FUTURE`, by the
 * IST calendar), it is at most `MAX_BACKDATE_DAYS` back (422 `DATE_TOO_OLD`), and it is in the year (422
 * `DATE_OUTSIDE_CURRENT_YEAR`). Dates are `YYYY-MM-DD`, so they compare as text.
 */
export function requireDiaryDate(date: string, today: string, year: YearSpan): void {
  if (date > today) refuse(ErrorCode.DATE_IN_FUTURE);
  if (date < addDays(today, -MAX_BACKDATE_DAYS)) refuse(ErrorCode.DATE_TOO_OLD);
  if (date < year.startDate || date > year.endDate) refuse(ErrorCode.DATE_OUTSIDE_CURRENT_YEAR);
}

/** A lesson as the diary sees it: the section taught and the subject taught in it. */
export interface DiaryLesson {
  sectionId: string;
  subjectId: string;
}

const lessonKey = (sectionId: string, subjectId: string) => `${sectionId}/${subjectId}`;

/**
 * How many of a teacher's lessons of a day still have no diary entry: each section and subject counts once, however
 * many periods it has, and an entry by anyone settles it (the diary is one entry a section, subject and day).
 */
export function dueLessonCount(
  lessons: readonly DiaryLesson[],
  written: readonly { section_id: string; subject_id: string }[],
): number {
  const done = new Set(written.map((entry) => lessonKey(entry.section_id, entry.subject_id)));
  const due = new Set(lessons.map((lesson) => lessonKey(lesson.sectionId, lesson.subjectId)));
  return [...due].filter((lesson) => !done.has(lesson)).length;
}

/** The lessons whose section is of a class with no holiday on the day: a class at home has no diary to write. */
export function lessonsOfSchoolDay(
  lessons: readonly DiaryLesson[],
  classOfSection: ReadonlyMap<string, string>,
  classesAtHome: ReadonlySet<string>,
): DiaryLesson[] {
  return lessons.filter((lesson) => {
    const classId = classOfSection.get(lesson.sectionId);
    return classId === undefined || !classesAtHome.has(classId);
  });
}
