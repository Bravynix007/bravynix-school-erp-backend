import { feeReceiptPrefix } from '../../platform/numbering/index.js';
import type { ReceiptSnapshot } from './fee-receipt.snapshot.js';

/**
 * The receipt a preview shows: this school's head over a payment that was never made. Its number ends in `SAMPLE`, so
 * a preview that is kept or passed on is not taken for a receipt.
 */
export function sampleReceipt(
  institution: ReceiptSnapshot['institution'],
  academicYear: string,
  paidDate: string,
): ReceiptSnapshot {
  return {
    institution,
    student: { name: 'Asha Rao', admissionNo: 'A-0142', className: 'Class 5', sectionName: 'A' },
    academicYear,
    receiptNo: `${feeReceiptPrefix(institution.code, academicYear)}SAMPLE`,
    amount: '12500.00',
    paidDate,
    paymentMode: 3,
    referenceNo: 'UPI 4417 0092',
    totalPayableAmount: '36000.00',
    paidAmount: '24500.00',
    balanceAmount: '11500.00',
  };
}
