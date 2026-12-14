import {
  estimateCostInr,
  monthStartOf,
  secondsUntilIstMidnight,
  secondsUntilIstNextMonth,
} from './ai.rules.js';

describe('the assistant’s time and cost rules', () => {
  it('counts the seconds to 00:00 India time', () => {
    // 18:30 UTC is midnight in India.
    expect(secondsUntilIstMidnight(new Date('2026-11-17T18:00:00Z'))).toBe(1800);
    expect(secondsUntilIstMidnight(new Date('2026-11-17T18:30:00Z'))).toBe(86_400);
    expect(secondsUntilIstMidnight(new Date('2026-11-17T05:00:00Z'))).toBe(13.5 * 3600);
  });

  it('counts the seconds to the 1st of the next month, India time, across a year end', () => {
    expect(secondsUntilIstNextMonth(new Date('2026-11-30T18:00:00Z'))).toBe(1800);
    expect(secondsUntilIstNextMonth(new Date('2026-12-31T05:00:00Z'))).toBe(13.5 * 3600);
    // 30 Nov 20:00 UTC is already 1 December in India.
    expect(secondsUntilIstNextMonth(new Date('2026-11-30T20:00:00Z'))).toBe(31 * 86_400 - 5400);
  });

  it('finds the first day of a month', () => {
    expect(monthStartOf('2026-11-17')).toBe('2026-11-01');
  });

  it('estimates a call’s cost in rupees from the tokens in and out', () => {
    expect(estimateCostInr(0, 0)).toBe(0);
    expect(estimateCostInr(1_000_000, 0)).toBe(25.2);
    expect(estimateCostInr(0, 1_000_000)).toBe(210);
    expect(estimateCostInr(2000, 60)).toBeCloseTo(0.063, 4);
  });
});
