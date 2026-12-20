import { feesSnapshot } from './fee-snapshot.rules.js';

describe('feesSnapshot', () => {
  it('gives the sums as they are and the share collected to one decimal', () => {
    expect(feesSnapshot({ total: '1000000.00', paid: '623400.00', pending: '376600.00' })).toEqual({
      total: '1000000.00',
      collected: '623400.00',
      pending: '376600.00',
      collectedPercent: 62.3,
    });
  });

  it('rounds the share, and reads all or nothing collected as 100 or 0', () => {
    expect(feesSnapshot({ total: '3.00', paid: '1.00', pending: '2.00' }).collectedPercent).toBe(
      33.3,
    );
    expect(feesSnapshot({ total: '3.00', paid: '2.00', pending: '1.00' }).collectedPercent).toBe(
      66.7,
    );
    expect(
      feesSnapshot({ total: '500.00', paid: '500.00', pending: '0.00' }).collectedPercent,
    ).toBe(100);
    expect(
      feesSnapshot({ total: '500.00', paid: '0.00', pending: '500.00' }).collectedPercent,
    ).toBe(0);
  });

  it('has no share while no account is billed', () => {
    expect(feesSnapshot({ total: '0.00', paid: '0.00', pending: '0.00' })).toEqual({
      total: '0.00',
      collected: '0.00',
      pending: '0.00',
      collectedPercent: null,
    });
  });
});
