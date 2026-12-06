import PDFDocument from 'pdfkit';
import type { ReceiptSnapshot } from './fee-receipt.snapshot.js';

const MODE_NAMES: Readonly<Record<number, string>> = {
  1: 'Cash',
  2: 'Bank transfer',
  3: 'UPI',
  4: 'Cheque',
};

const LEFT = 56;
const RIGHT = 539;
const LABEL_WIDTH = 150;

/** `2026-06-01` as `01-06-2026`, the way a receipt in India reads. */
export function receiptDate(day: string): string {
  const [year, month, date] = day.split('-');
  return `${date}-${month}-${year}`;
}

/**
 * Text the built-in Helvetica can write: anything outside Latin-1 becomes `?`, since that font has no other letters
 * (and no rupee sign, so amounts are written `Rs.`).
 */
export function plain(text: string): string {
  return text.replace(/[^\x20-\x7E -ÿ]/g, '?');
}

/** The lines the receipt shows, in order: what each means and the value the snapshot froze. */
export function receiptLines(snapshot: ReceiptSnapshot): { label: string; value: string }[] {
  const lines = [
    { label: 'Receipt no.', value: snapshot.receiptNo },
    { label: 'Date of payment', value: receiptDate(snapshot.paidDate) },
    { label: 'Student', value: snapshot.student.name },
    { label: 'Admission ID', value: snapshot.student.admissionNo ?? '-' },
    {
      label: 'Class',
      value: [snapshot.student.className, snapshot.student.sectionName]
        .filter((part) => part !== null && part !== '')
        .join(' - '),
    },
    { label: 'Academic year', value: snapshot.academicYear },
    { label: 'Payment mode', value: MODE_NAMES[snapshot.paymentMode] ?? 'Other' },
  ];
  if (snapshot.referenceNo) lines.push({ label: 'Reference', value: snapshot.referenceNo });
  lines.push(
    { label: 'Amount received', value: `Rs. ${snapshot.amount}` },
    { label: 'Total fee payable', value: `Rs. ${snapshot.totalPayableAmount}` },
    { label: 'Total paid so far', value: `Rs. ${snapshot.paidAmount}` },
    { label: 'Balance', value: `Rs. ${snapshot.balanceAmount}` },
  );
  return lines.map(({ label, value }) => ({ label, value: plain(value) }));
}

/**
 * The receipt as a one-page PDF, written from what the receipt froze (DDD 9.9): the same figures and names whenever
 * it is made. A cancelled receipt is stamped with the day it was cancelled and keeps every figure it had. It holds no
 * note and no reason, because a parent can download it.
 */
export function renderReceiptPdf(
  snapshot: ReceiptSnapshot,
  cancelledOn: string | null,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({
      size: 'A4',
      margin: LEFT,
      info: { Title: `Fee receipt ${plain(snapshot.receiptNo)}`, Producer: 'School ERP' },
    });
    const parts: Buffer[] = [];
    document.on('data', (part: Buffer) => parts.push(part));
    document.on('end', () => resolve(Buffer.concat(parts)));
    document.on('error', reject);

    document
      .font('Helvetica-Bold')
      .fontSize(18)
      .text(plain(snapshot.institution.name), { align: 'center' });
    document.moveDown(0.3).font('Helvetica').fontSize(13).text('Fee receipt', { align: 'center' });
    document.moveDown(1);
    document.moveTo(LEFT, document.y).lineTo(RIGHT, document.y).stroke();
    document.moveDown(1);

    for (const { label, value } of receiptLines(snapshot)) {
      const top = document.y;
      document.font('Helvetica').fontSize(11).fillColor('#555555').text(label, LEFT, top, {
        width: LABEL_WIDTH,
      });
      document
        .font('Helvetica-Bold')
        .fillColor('#000000')
        .text(value, LEFT + LABEL_WIDTH, top, { width: RIGHT - LEFT - LABEL_WIDTH });
      document.moveDown(0.6);
    }

    if (cancelledOn !== null) {
      document.moveDown(1);
      document
        .font('Helvetica-Bold')
        .fontSize(26)
        .fillColor('#B00020')
        .text('CANCELLED', LEFT, document.y, { align: 'center' });
      document
        .font('Helvetica')
        .fontSize(11)
        .text(`on ${receiptDate(cancelledOn)}`, { align: 'center' });
    }

    document.end();
  });
}
