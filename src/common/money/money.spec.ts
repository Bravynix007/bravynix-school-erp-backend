import { fromCents, receiptAmount, rupees, toCents } from './money.js';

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

describe('rupees', () => {
  it.each([
    ['0.00', '₹0.00'],
    ['999.50', '₹999.50'],
    ['1000.00', '₹1,000.00'],
    ['100000.00', '₹1,00,000.00'],
    ['1234567.50', '₹12,34,567.50'],
  ])('writes %s as %s', (amount, text) => {
    expect(rupees(amount)).toBe(text);
  });
});

describe('receiptAmount', () => {
  it('writes an amount with Indian grouping and no rupee sign, and a discount with its sign', () => {
    expect(receiptAmount('1234567.50')).toBe('Rs. 12,34,567.50');
    expect(receiptAmount('-500.00')).toBe('- Rs. 500.00');
    expect(receiptAmount('0.00')).toBe('Rs. 0.00');
  });
});
