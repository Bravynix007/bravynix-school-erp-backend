import { toCents } from '../../common/money/money.js';
import { sampleReceipt } from './fee-receipt.sample.js';

describe('sampleReceipt', () => {
  const sample = sampleReceipt({ name: 'Green Valley', code: 'GVS' }, '2026-27', '2026-12-26');

  it('is this school’s receipt, numbered so that it is not taken for a real one', () => {
    expect(sample.institution).toEqual({ name: 'Green Valley', code: 'GVS' });
    expect(sample.receiptNo).toBe('GVS/2026-27/SAMPLE');
    expect(sample.paidDate).toBe('2026-12-26');
  });

  it('adds up', () => {
    const paid = toCents(sample.paidAmount);
    expect(toCents(sample.balanceAmount)).toBe(toCents(sample.totalPayableAmount) - paid);
    expect(paid).toBeGreaterThanOrEqual(toCents(sample.amount));
  });
});
