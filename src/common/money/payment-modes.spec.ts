import { PAYMENT_MODES, paymentModeName } from './payment-modes.js';

describe('payment modes', () => {
  it('are Cash, Bank transfer, UPI and Cheque', () => {
    expect(PAYMENT_MODES).toEqual([1, 2, 3, 4]);
    expect(PAYMENT_MODES.map(paymentModeName)).toEqual(['Cash', 'Bank transfer', 'UPI', 'Cheque']);
  });

  it('prints a mode it does not know as Other', () => {
    expect(paymentModeName(9)).toBe('Other');
  });
});
