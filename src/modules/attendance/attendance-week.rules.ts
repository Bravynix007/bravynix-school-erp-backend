import { addDays } from '../../common/time/calendar-days.js';

/** What the active sessions of one day add up to, across the sections of an Institution. */
export interface DayTotals {
  /** `YYYY-MM-DD`. */
  date: string;
  /** Students on the registers taken that day. */
  roster: number;
  /** Present and Late, each one; Half day counts as half. */
  attended: number;
}

/** One day of the week chart: the share attended, `null` when no register was taken (a Sunday, a holiday). */
export interface WeekDay {
  date: string;
  percentage: number | null;
}

/** The week of an Institution on the Owner's and the Admin's home (API design 10.27). */
export interface WeekAttendanceCard {
  /** The seven days ending today, the earliest first. */
  days: WeekDay[];
  /** Over every register of those seven days; `null` when none was taken. */
  weekPercentage: number | null;
  /** The same for the seven days before; `null` when none was taken. */
  previousWeekPercentage: number | null;
}

/** Days in the week the card tells. */
export const WEEK_DAYS = 7;

/** Two decimals, as the student calendar tells its percentage: (Present + Late + half of Half day) over the roster. */
export function sharePercentage(attended: number, roster: number): number | null {
  return roster === 0 ? null : Math.round((attended / roster) * 10_000) / 100;
}

function share(totals: readonly DayTotals[]): number | null {
  return sharePercentage(
    totals.reduce((sum, day) => sum + day.attended, 0),
    totals.reduce((sum, day) => sum + day.roster, 0),
  );
}

/** The first day the card needs: the start of the week before the one that ends today. */
export function weekCardStart(today: string): string {
  return addDays(today, -(2 * WEEK_DAYS - 1));
}

/** The card told from the days that had a register, between `weekCardStart(today)` and `today`. */
export function weekAttendanceCard(
  totals: readonly DayTotals[],
  today: string,
): WeekAttendanceCard {
  const thisWeekFrom = addDays(today, -(WEEK_DAYS - 1));
  const byDate = new Map(totals.map((day) => [day.date, day]));
  const days = Array.from({ length: WEEK_DAYS }, (_, index) => {
    const date = addDays(thisWeekFrom, index);
    const day = byDate.get(date);
    return { date, percentage: day ? sharePercentage(day.attended, day.roster) : null };
  });
  return {
    days,
    weekPercentage: share(totals.filter((day) => day.date >= thisWeekFrom && day.date <= today)),
    previousWeekPercentage: share(
      totals.filter((day) => day.date >= weekCardStart(today) && day.date < thisWeekFrom),
    ),
  };
}
