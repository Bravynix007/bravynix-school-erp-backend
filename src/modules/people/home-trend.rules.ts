import { addDays } from '../../common/time/calendar-days.js';

/** The weekly points of the student trend, today's included. */
export const TREND_POINTS = 8;

/** One point of the trend: the students the Institution had at the end of a week. */
export interface TrendPoint {
  /** `YYYY-MM-DD`: today for the last point, then every seventh day back. */
  date: string;
  students: number;
}

/** The days the trend is read on, the earliest first, the last being today. */
export function trendDays(today: string): string[] {
  return Array.from({ length: TREND_POINTS }, (_, index) =>
    addDays(today, -7 * (TREND_POINTS - 1 - index)),
  );
}

/** The trend from the counts read on `trendDays`. */
export function trendPoints(days: readonly string[], counts: readonly number[]): TrendPoint[] {
  return days.map((date, index) => ({ date, students: counts[index] ?? 0 }));
}
