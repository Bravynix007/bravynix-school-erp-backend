/** How money was paid (PRD 11.4): 1 Cash, 2 Bank transfer, 3 UPI, 4 Cheque. */
export const PAYMENT_MODES = [1, 2, 3, 4] as const;

const NAMES: Readonly<Record<number, string>> = {
  1: 'Cash',
  2: 'Bank transfer',
  3: 'UPI',
  4: 'Cheque',
};

/** The name a receipt prints for a payment mode. */
export function paymentModeName(mode: number): string {
  return NAMES[mode] ?? 'Other';
}
