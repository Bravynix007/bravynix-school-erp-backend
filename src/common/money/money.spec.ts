import { fromCents, toCents } from './money.js';

describe('toCents and fromCents', () => {
  it.each([
    ['0.00', 0n],
    ['1234.50', 123450n],
    ['-500.00', -50000n],
    ['99999999.99', 9999999999n],
  ])('reads %s as %s and writes it back', (text, cents) => {
    expect(toCents(text)).toBe(cents);
    expect(fromCents(cents)).toBe(text);
  });

  it('pads the paise to two digits', () => {
    expect(fromCents(5n)).toBe('0.05');
    expect(fromCents(-5n)).toBe('-0.05');
  });
});
