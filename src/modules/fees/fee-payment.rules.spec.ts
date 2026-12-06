import { needsReference, paidDateProblem, PaymentMode } from './fee-payment.rules.js';

describe('needsReference', () => {
  it('asks for a reference for every mode but cash', () => {
    expect([1, 2, 3, 4].map(needsReference)).toEqual([false, true, true, true]);
    expect(needsReference(PaymentMode.Upi)).toBe(true);
  });
});

describe('paidDateProblem', () => {
  const today = '2026-06-01';
  const start = '2026-04-01';

  it.each([
    ['2026-06-01', undefined],
    ['2026-04-01', undefined],
    ['2026-05-15', undefined],
    ['2026-06-02', 'DATE_IN_FUTURE'],
    ['2027-01-01', 'DATE_IN_FUTURE'],
    ['2026-03-31', 'DATE_OUTSIDE_CURRENT_YEAR'],
  ])('%s is %s', (paid, problem) => {
    expect(paidDateProblem(paid, today, start)).toBe(problem);
  });

  it('answers a day that has not come before one that is out of the year', () => {
    expect(paidDateProblem('2026-06-02', '2026-03-01', '2026-04-01')).toBe('DATE_IN_FUTURE');
  });

  it('takes a payment after the year ended: arrears are collected under that year', () => {
    expect(paidDateProblem('2027-06-01', '2027-06-01', '2026-04-01')).toBeUndefined();
  });
});
