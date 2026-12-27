/**
 * Money as the API writes it: a decimal string with exactly two decimals (API design 7.5). It is worked in whole paise
 * (`bigint`), never in floating point, so a sum of rupees and paise is exact.
 */

/** The largest amount the money columns hold: numeric(12,2), in paise. */
export const MAX_CENTS = 999_999_999_999n;

/** `"1234.50"` as paise-sized whole units (1/100 rupee). The input is already a validated two-decimal string. */
export function toCents(amount: string): bigint {
  const negative = amount.startsWith('-');
  const [whole, fraction] = amount.replace('-', '').split('.') as [string, string];
  const cents = BigInt(whole) * 100n + BigInt(fraction);
  return negative ? -cents : cents;
}

export function fromCents(cents: bigint): string {
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  const text = `${String(absolute / 100n)}.${String(absolute % 100n).padStart(2, '0')}`;
  return negative ? `-${text}` : text;
}

/** Money as a request writes it: whole rupees (up to ten digits) and exactly two decimals, never negative. */
export const MONEY_PATTERN = /^\d{1,10}\.\d{2}$/;

/** `1234567.5` as the Indian grouping people read, `12,34,567.50`. */
export function rupees(amount: string): string {
  const [whole, fraction] = amount.split('.') as [string, string];
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `₹${grouped}.${fraction}`;
}

/** `-1234.50` as `- Rs. 1,234.50`: the built-in font has no rupee sign. */
export function receiptAmount(amount: string): string {
  const negative = amount.startsWith('-');
  return `${negative ? '- ' : ''}Rs. ${rupees(negative ? amount.slice(1) : amount).slice(1)}`;
}
