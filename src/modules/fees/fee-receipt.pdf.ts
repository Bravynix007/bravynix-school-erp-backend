import { paymentModeName } from '../../common/money/payment-modes.js';
import {
  FEATURES_OFF,
  printedDate,
  renderPdf,
  textWriter,
  writeLines,
  type LabelledLine,
} from '../../platform/pdf/index.js';
import type { ReceiptSnapshot } from './fee-receipt.snapshot.js';

const LEFT = 56;
const RIGHT = 539;
const LABEL_WIDTH = 150;

/** The lines the receipt shows, in order: what each means and the value the snapshot froze. */
export function receiptLines(snapshot: ReceiptSnapshot): LabelledLine[] {
  const lines = [
    { label: 'Receipt no.', value: snapshot.receiptNo },
    { label: 'Date of payment', value: printedDate(snapshot.paidDate) },
    { label: 'Student', value: snapshot.student.name },
    { label: 'Admission ID', value: snapshot.student.admissionNo ?? '-' },
    {
      label: 'Class',
      value: [snapshot.student.className, snapshot.student.sectionName]
        .filter((part) => part !== null && part !== '')
        .join(' - '),
    },
    { label: 'Academic year', value: snapshot.academicYear },
    { label: 'Payment mode', value: paymentModeName(snapshot.paymentMode) },
  ];
  if (snapshot.referenceNo) lines.push({ label: 'Reference', value: snapshot.referenceNo });
  lines.push(
    { label: 'Amount received', value: `Rs. ${snapshot.amount}` },
    { label: 'Total fee payable', value: `Rs. ${snapshot.totalPayableAmount}` },
    { label: 'Total paid so far', value: `Rs. ${snapshot.paidAmount}` },
    { label: 'Balance', value: `Rs. ${snapshot.balanceAmount}` },
  );
  return lines;
}

/**
 * The receipt as a one-page PDF, written from what the receipt froze (DDD 9.9): the same figures and names whenever
 * it is made. A cancelled receipt is stamped with the day it was cancelled and keeps every figure it had. It holds no
 * note and no reason, because a parent can download it. `off` is the layout features switched off per font; a test
 * passes `{}` to show a run that cannot be laid out is written as question marks and does not stop the receipt.
 */
export function renderReceiptPdf(
  snapshot: ReceiptSnapshot,
  cancelledOn: string | null,
  off: typeof FEATURES_OFF = FEATURES_OFF,
): Promise<Buffer> {
  const title = `Fee receipt ${snapshot.receiptNo}`;
  return renderPdf({ margin: LEFT, title }, (document) => {
    const write = textWriter(document, off);
    const centred = { x: LEFT, width: RIGHT - LEFT, centred: true };

    write(snapshot.institution.name, { ...centred, y: document.y, size: 18 });
    document.moveDown(0.3).font('Helvetica').fontSize(13).text('Fee receipt', { align: 'center' });
    document.moveDown(1);
    document.moveTo(LEFT, document.y).lineTo(RIGHT, document.y).stroke();
    document.moveDown(1);

    writeLines(document, write, receiptLines(snapshot), {
      left: LEFT,
      right: RIGHT,
      labelWidth: LABEL_WIDTH,
    });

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
        .text(`on ${printedDate(cancelledOn)}`, { align: 'center' });
    }
  });
}
