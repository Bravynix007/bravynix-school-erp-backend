/**
 * What a receipt freezes when it is made (DDD 9.9): the figures and the names as they were that day, so a PDF made a
 * year later shows the same page. It leaves out the receipt note and the concession note, since a parent can download
 * the PDF. Never edited: a database trigger refuses any change to it.
 */
export interface ReceiptSnapshot {
  /** The school's head: its address and phone number are there when it chose to print them (PRD 8.4). */
  institution: { name: string; code: string; address?: string; phone?: string };
  student: {
    name: string;
    admissionNo: string | null;
    className: string;
    sectionName: string | null;
  };
  /** The label the receipt number carries, `2026-27`. */
  academicYear: string;
  receiptNo: string;
  amount: string;
  paidDate: string;
  paymentMode: number;
  referenceNo: string | null;
  /** The account after this payment. */
  totalPayableAmount: string;
  paidAmount: string;
  balanceAmount: string;
}

/** A student's name as a receipt writes it. */
export function fullName(firstName: string, lastName: string | null): string {
  return [firstName, lastName].filter((part) => part !== null && part !== '').join(' ');
}
