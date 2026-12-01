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
