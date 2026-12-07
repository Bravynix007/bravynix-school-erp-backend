import {
  OVERDUE_LOOK_BACK_DAYS,
  ReminderKind,
  isReminderHour,
  isWeeklyListDay,
  reminderKind,
  reminderWindow,
} from './fee-reminder.rules.js';

describe('fee reminder rules', () => {
  it('goes out from 8 in the morning up to, not including, 9 at night', () => {
    expect([7, 8, 12, 20, 21, 22, 0].map(isReminderHour)).toEqual([
      false,
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  it('looks from a week back to 3 days ahead', () => {
    expect(OVERDUE_LOOK_BACK_DAYS).toBe(7);
    expect(reminderWindow('2026-06-10')).toEqual({ from: '2026-06-03', through: '2026-06-13' });
  });

  it('gives an instalment due in 3 days, due today, and newly overdue their reminders, and nothing else', () => {
    const today = '2026-06-10';
    expect(reminderKind('2026-06-13', today)).toBe(ReminderKind.Before);
    expect(reminderKind('2026-06-10', today)).toBe(ReminderKind.Due);
    expect(reminderKind('2026-06-09', today)).toBe(ReminderKind.Overdue);
    expect(reminderKind('2026-06-03', today)).toBe(ReminderKind.Overdue);
    expect(reminderKind('2026-06-02', today)).toBeUndefined();
    expect(reminderKind('2026-06-11', today)).toBeUndefined();
    expect(reminderKind('2026-06-12', today)).toBeUndefined();
    expect(reminderKind('2026-06-14', today)).toBeUndefined();
  });

  it('sends the weekly list on Mondays', () => {
    expect(isWeeklyListDay('2026-06-01')).toBe(true);
    expect(isWeeklyListDay('2026-06-02')).toBe(false);
    expect(isWeeklyListDay('2026-06-07')).toBe(false);
    expect(isWeeklyListDay('2026-06-08')).toBe(true);
  });
});
