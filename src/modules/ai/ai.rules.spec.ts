import {
  capLevelsReached,
  capUsedPercent,
  estimateCostInr,
  monthStartOf,
  questionCost,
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
    expect(estimateCostInr(1_000_000, 0)).toBe(28.5);
    expect(estimateCostInr(0, 1_000_000)).toBe(237.5);
    expect(estimateCostInr(2000, 60)).toBe(0.07125);
  });

  it('prices a typical question until there are 100 real ones to average', () => {
    expect(questionCost(0, 0)).toEqual({ costPerQuestionInr: '0.2328', costFromOwnUse: false });
    expect(questionCost(99, 9.9)).toEqual({ costPerQuestionInr: '0.2328', costFromOwnUse: false });
    expect(questionCost(100, 12.34)).toEqual({
      costPerQuestionInr: '0.1234',
      costFromOwnUse: true,
    });
    expect(questionCost(3000, 450)).toEqual({ costPerQuestionInr: '0.1500', costFromOwnUse: true });
  });

  it('works out the cap levels a month has reached', () => {
    expect(capLevelsReached(0, 100)).toEqual([]);
    expect(capLevelsReached(79, 100)).toEqual([]);
    expect(capLevelsReached(80, 100)).toEqual([80]);
    expect(capLevelsReached(99, 100)).toEqual([80]);
    expect(capLevelsReached(100, 100)).toEqual([80, 100]);
    expect(capLevelsReached(250, 100)).toEqual([80, 100]);
    // 80% of 3 is 2.4, so the third question is the first that reaches it.
    expect(capLevelsReached(2, 3)).toEqual([]);
    expect(capLevelsReached(3, 3)).toEqual([80, 100]);
    expect(capLevelsReached(5, 0)).toEqual([]);
  });

  it('shows how much of the cap is used, with one decimal, and a cap of 0 as used up', () => {
    expect(capUsedPercent(0, 3000)).toBe(0);
    expect(capUsedPercent(1, 3)).toBe(33.3);
    expect(capUsedPercent(2400, 3000)).toBe(80);
    expect(capUsedPercent(3600, 3000)).toBe(120);
    expect(capUsedPercent(0, 0)).toBe(100);
  });
});
