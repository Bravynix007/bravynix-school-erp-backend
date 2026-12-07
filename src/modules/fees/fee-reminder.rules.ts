import { addDays } from '../../common/time/calendar-days.js';

/** Days before the due date that the first reminder goes out (PRD decision 27: "fee reminder 3 days before due"). */
export const REMIND_DAYS_BEFORE = 3;

/**
 * How far back an overdue instalment is still told of. A notice is written once for the instalment (its key and its
 * time are the instalment's), so looking back only catches a day the worker was down; it never tells anyone twice.
 */
export const OVERDUE_LOOK_BACK_DAYS = 7;

/**
 * The hours of the IST day (0 to 23) in which the daily sweep runs, from 8 am up to 9 pm, so a phone is not woken at
 * night (owner decision of 6 Dec 2026). A sweep that did not run in the window is not made up at night: the next day's
 * catches an overdue instalment, which has a look-back.
 */
export const SWEEP_FROM_HOUR_IST = 8;
export const SWEEP_UNTIL_HOUR_IST = 21;

/** Whether the IST hour (0 to 23) is inside the hours reminders go out in. */
export function isReminderHour(hourIst: number): boolean {
  return hourIst >= SWEEP_FROM_HOUR_IST && hourIst < SWEEP_UNTIL_HOUR_IST;
}

/** The weekly list of overdue students goes out on this day of the week (0 is Sunday): Monday. */
export const WEEKLY_LIST_DAY = 1;

/** What a reminder is about: 1 due in 3 days, 2 due today, 3 became overdue. */
export const ReminderKind = { Before: 1, Due: 2, Overdue: 3 } as const;
export type ReminderKind = (typeof ReminderKind)[keyof typeof ReminderKind];

/** The due dates a sweep on `today` looks at: from the oldest overdue day it still catches to the first reminder. */
export function reminderWindow(today: string): { from: string; through: string } {
  return {
    from: addDays(today, -OVERDUE_LOOK_BACK_DAYS),
    through: addDays(today, REMIND_DAYS_BEFORE),
  };
}

/**
 * Which reminder an unpaid instalment gets on `today`, or none. An instalment due in 3 days or today gets its reminder
 * that day only; one that became overdue (a due date from the look-back to yesterday) is told of once, and a rerun the
 * next day writes nothing new.
 */
export function reminderKind(dueDate: string, today: string): ReminderKind | undefined {
  if (dueDate === addDays(today, REMIND_DAYS_BEFORE)) return ReminderKind.Before;
  if (dueDate === today) return ReminderKind.Due;
  if (dueDate < today && dueDate >= addDays(today, -OVERDUE_LOOK_BACK_DAYS)) {
    return ReminderKind.Overdue;
  }
  return undefined;
}

/** The IST day of the week (0 is Sunday) of a calendar date. */
function dayOfWeek(date: string): number {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay();
}

/** Whether the weekly list of overdue students goes out on `today`. */
export function isWeeklyListDay(today: string): boolean {
  return dayOfWeek(today) === WEEKLY_LIST_DAY;
}
