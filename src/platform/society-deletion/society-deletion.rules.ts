import { addDays } from '../../common/time/calendar-days.js';
import { startOfIstDay, toIstDate } from '../../common/time/clock.js';

/**
 * The rules of deleting a departed Society (PRD 9.10, DDD 14.4, API design 10.4m, owner decisions of 25 Dec 2026).
 */

/** The job that deletes a Society's data. */
export const SOCIETY_PURGE_JOB = 'society.purge';

/** The wait between scheduling a deletion and running it, in days (fixed in V1). */
export const WAIT_DAYS = 30;

/** How long before the deletion the Owners are reminded, in days. */
export const REMINDER_DAYS = 7;

/** The time of the IST day a deletion runs at: 2:30 AM, when nobody works. */
const START_MINUTES_IST = 2 * 60 + 30;

/** How often the worker looks for deletions that are due and Owners to remind. */
export const RUNNER_INTERVAL_MS = 10 * 60_000;

/** How long after a purge job was made another may be, so one that keeps failing is not tried without a pause. */
export const REQUEUE_AFTER_MS = 60 * 60_000;

/** How many rows one transaction of the purge removes, which keeps its locks short. */
export const PURGE_ROW_BATCH = 5_000;

/** How many accounts one transaction of the purge ends. */
export const PURGE_ACCOUNT_BATCH = 500;

/** How many file objects are removed between two renewals of the job's lease. */
export const PURGE_FILE_BATCH = 100;

/** The steps of a purge, in the order they run; `societies.purge_steps_done` counts them. */
export const PURGE_STEPS = [
  'record',
  'files',
  'accounts',
  'records',
  'activityLog',
  'finish',
] as const;
export type PurgeStep = (typeof PURGE_STEPS)[number];

/** Where the record of a purge is kept outside the database, so a restored database can be purged again. */
export const purgeRecordKey = (societyId: string): string => `_purges/${societyId}.json`;

/** 2:30 AM IST on the day `WAIT_DAYS` after today in India. */
export function deletionDueAt(now: Date): Date {
  const day = addDays(toIstDate(now), WAIT_DAYS);
  return new Date(startOfIstDay(day).getTime() + START_MINUTES_IST * 60_000);
}

/** Whether what the Super Admin typed is the Society's name, whatever the case and the space around it. */
export function isNameConfirmed(typed: string, name: string): boolean {
  return typed.trim().toLowerCase() === name.trim().toLowerCase();
}

/** A foreign key: rows of `child` point at rows of `parent`. */
export interface TableReference {
  child: string;
  parent: string;
}

/**
 * `tables` in an order their rows can be deleted in: every table before the ones its rows point at. References to and
 * from other tables do not count, nor does a table's reference to itself. Throws when the references form a circle.
 */
export function childrenFirst(
  tables: readonly string[],
  references: readonly TableReference[],
): string[] {
  const wanted = new Set(tables);
  const children = new Map<string, Set<string>>(tables.map((table) => [table, new Set()]));
  for (const { child, parent } of references) {
    if (child !== parent && wanted.has(child)) children.get(parent)?.add(child);
  }
  const ordered: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (table: string): void => {
    if (state.get(table) === 'done') return;
    if (state.get(table) === 'visiting') {
      throw new Error(`The foreign keys through ${table} form a circle`);
    }
    state.set(table, 'visiting');
    for (const child of [...children.get(table)!].toSorted()) visit(child);
    state.set(table, 'done');
    ordered.push(table);
  };
  for (const table of [...wanted].toSorted()) visit(table);
  return ordered;
}
