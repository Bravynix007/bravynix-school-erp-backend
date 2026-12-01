import { ErrorCode } from '../../common/http/error-codes.js';

/** How a fee was paid (API design 10.20): 1 Cash, 2 Bank transfer, 3 UPI, 4 Cheque. */
export const PaymentMode = { Cash: 1, BankTransfer: 2, Upi: 3, Cheque: 4 } as const;
export const PAYMENT_MODES = [1, 2, 3, 4] as const;

/** The modes that leave a trace outside the school, so the payment names it (the transaction ID, the cheque number). */
export function needsReference(mode: number): boolean {
  return mode !== PaymentMode.Cash;
}

/**
 * The date of a payment against today and the day its academic year starts (API design 10.20): it has come (422
 * `DATE_IN_FUTURE`, by the IST calendar) and the year had started (422 `DATE_OUTSIDE_CURRENT_YEAR`). A year that has
 * ended still takes payments: what is owed after the year is collected under that year's account. Dates are
 * `YYYY-MM-DD`, so they compare as text.
 */
export function paidDateProblem(
  paidDate: string,
  today: string,
  yearStart: string,
): typeof ErrorCode.DATE_IN_FUTURE | typeof ErrorCode.DATE_OUTSIDE_CURRENT_YEAR | undefined {
  if (paidDate > today) return ErrorCode.DATE_IN_FUTURE;
  if (paidDate < yearStart) return ErrorCode.DATE_OUTSIDE_CURRENT_YEAR;
  return undefined;
}
