/** The category of admission follow-up notices (DDD 9.8) and the screen they open: the enquiry (target type 8). */
export const ADMISSION_CATEGORY = 6;
export const ENQUIRY_TARGET = 8;

/**
 * The hours of the IST day (0 to 23) in which the daily sweep runs: the same window as the fee reminders, from 8 in
 * the morning up to 9 at night (owner decision of 6 Dec 2026), so a phone is not woken at night. A day the sweep did not
 * run in that window is not made up: the follow-up date has passed.
 */
export const SWEEP_FROM_HOUR_IST = 8;
export const SWEEP_UNTIL_HOUR_IST = 21;

export function isReminderHour(hourIst: number): boolean {
  return hourIst >= SWEEP_FROM_HOUR_IST && hourIst < SWEEP_UNTIL_HOUR_IST;
}
