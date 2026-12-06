import { plain, receiptDate, receiptLines, renderReceiptPdf } from './fee-receipt.pdf.js';
import type { ReceiptSnapshot } from './fee-receipt.snapshot.js';

const snapshot: ReceiptSnapshot = {
  institution: { name: 'Greenfield Public School', code: 'GPS' },
  student: { name: 'Asha Rao', admissionNo: 'A-101', className: 'Class 5', sectionName: 'A' },
  academicYear: '2026-27',
  receiptNo: 'GPS/2026-27/000007',
  amount: '6000.00',
  paidDate: '2026-06-01',
  paymentMode: 3,
  referenceNo: 'UPI-9921',
  totalPayableAmount: '30000.00',
  paidAmount: '8000.00',
  balanceAmount: '22000.00',
};

describe('the receipt PDF (DDD 9.9)', () => {
  it('writes a date as day-month-year', () => {
    expect(receiptDate('2026-06-01')).toBe('01-06-2026');
  });

  it('keeps Latin text and turns any other letter into a question mark', () => {
    expect(plain('José Ñandú')).toBe('José Ñandú');
    expect(plain('Asha ఆశ')).toBe('Asha ??');
  });

  it('lists what the snapshot froze, with a reference only when there is one', () => {
    const lines = receiptLines(snapshot);
    expect(lines.map((line) => line.label)).toEqual([
      'Receipt no.',
      'Date of payment',
      'Student',
      'Admission ID',
      'Class',
      'Academic year',
      'Payment mode',
      'Reference',
      'Amount received',
      'Total fee payable',
      'Total paid so far',
      'Balance',
    ]);
    // Every value is pinned, so a line that shows the wrong figure (the balance as what was paid) is caught.
    expect(lines).toEqual([
      { label: 'Receipt no.', value: 'GPS/2026-27/000007' },
      { label: 'Date of payment', value: '01-06-2026' },
      { label: 'Student', value: 'Asha Rao' },
      { label: 'Admission ID', value: 'A-101' },
      { label: 'Class', value: 'Class 5 - A' },
      { label: 'Academic year', value: '2026-27' },
      { label: 'Payment mode', value: 'UPI' },
      { label: 'Reference', value: 'UPI-9921' },
      { label: 'Amount received', value: 'Rs. 6000.00' },
      { label: 'Total fee payable', value: 'Rs. 30000.00' },
      { label: 'Total paid so far', value: 'Rs. 8000.00' },
      { label: 'Balance', value: 'Rs. 22000.00' },
    ]);
    const cash = receiptLines({ ...snapshot, paymentMode: 1, referenceNo: null });
    expect(cash.map((line) => line.label)).not.toContain('Reference');
  });

  it('shows a class with no section and a student with no admission ID plainly', () => {
    const lines = receiptLines({
      ...snapshot,
      student: { ...snapshot.student, admissionNo: null, sectionName: null },
    });
    expect(lines.find((line) => line.label === 'Class')?.value).toBe('Class 5');
    expect(lines.find((line) => line.label === 'Admission ID')?.value).toBe('-');
  });

  it('renders a PDF, and a longer one when the receipt is cancelled', async () => {
    const active = await renderReceiptPdf(snapshot, null);
    const cancelled = await renderReceiptPdf(snapshot, '2026-06-02');
    expect(active.subarray(0, 5).toString()).toBe('%PDF-');
    expect(cancelled.subarray(0, 5).toString()).toBe('%PDF-');
    expect(cancelled.length).toBeGreaterThan(active.length);
  });
});
