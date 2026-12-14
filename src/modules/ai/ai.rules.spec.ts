import { describe, expect, it } from 'vitest';
import { indiaDate } from './ai.rules.js';

describe('indiaDate', () => {
  it('moves to the next day at 18:30 UTC, which is midnight in India', () => {
    expect(indiaDate(new Date('2026-12-14T18:29:59Z'))).toBe('2026-12-14');
    expect(indiaDate(new Date('2026-12-14T18:30:00Z'))).toBe('2026-12-15');
  });

  it('reads an early morning in India as that day, not the day before in UTC', () => {
    expect(indiaDate(new Date('2026-12-14T00:10:00+05:30'))).toBe('2026-12-14');
  });

  it('crosses a month and a year end', () => {
    expect(indiaDate(new Date('2026-12-31T19:00:00Z'))).toBe('2027-01-01');
  });
});
