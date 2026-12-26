import type { Tx } from '../../platform/database/index.js';

/** The days from `from` to `to`, both included. */
export interface Days {
  from: string;
  to: string;
}

/** A class a child sat in, from a day to a day, or still (`endDate` null). */
export interface ClassPlace {
  classId: string;
  startDate: string;
  endDate: string | null;
}

/** The students a holiday keeps at home: who is in one of its classes (none is every class) on its days. */
export interface HolidayReach {
  /** The Institution of the holiday, or null for one of the whole Society. */
  institutionId: string | null;
  predefinedClassIds: readonly string[];
  days: Days;
}

/**
 * What Events asks of People: who the people of an audience are, and where a child sat. The staff, guardians and
 * students belong to People, which provides this (SDD 9.3 rules 1 and 7); every call runs in the caller's transaction,
 * under row-level security.
 */
export abstract class EventPeople {
  /**
   * The people who work in the Society or, with an Institution, there: the Owners, the Admins and the Teachers and
   * Staff, each once.
   */
  abstract staffUserIds(
    tx: Tx,
    societyId: string,
    institutionId: string | null,
  ): Promise<readonly string[]>;

  /**
   * The people who guard an active student of the Institution, or of the whole Society for none, each once. With
   * predefined classes only those who guard a student placed, on one of the days, in a class made from one of them.
   */
  abstract parentUserIds(
    tx: Tx,
    institutionId: string | null,
    predefinedClassIds: readonly string[],
    days: Days,
  ): Promise<readonly string[]>;

  /**
   * The people who guard a student that `before` keeps at home and `after` no longer does (none of them when there is
   * no holiday `after`, so all of `before`), each once. A parent of two children is named when either loses it.
   */
  abstract parentsLosingHoliday(
    tx: Tx,
    before: HolidayReach,
    after: HolidayReach | null,
  ): Promise<readonly string[]>;

  /** The classes the student sat in on any of the days. */
  abstract childPlaces(tx: Tx, studentId: string, days: Days): Promise<readonly ClassPlace[]>;
}
