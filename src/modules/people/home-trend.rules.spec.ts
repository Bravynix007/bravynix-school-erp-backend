import { TREND_POINTS, trendDays, trendPoints } from './home-trend.rules.js';

describe('trendDays', () => {
  it('is eight days a week apart, the earliest first and today last', () => {
    const days = trendDays('2026-11-17');
    expect(days).toHaveLength(TREND_POINTS);
    expect(days[0]).toBe('2026-09-29');
    expect(days.at(-1)).toBe('2026-11-17');
    expect(days.at(-2)).toBe('2026-11-10');
  });
});

describe('trendPoints', () => {
  it('pairs each day with its count', () => {
    expect(trendPoints(['2026-11-10', '2026-11-17'], [40, 42])).toEqual([
      { date: '2026-11-10', students: 40 },
      { date: '2026-11-17', students: 42 },
    ]);
  });
});
