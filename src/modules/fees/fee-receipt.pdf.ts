import { receiptAmount } from '../../common/money/money.js';
import { paymentModeName } from '../../common/money/payment-modes.js';
import {
  FEATURES_OFF,
  printableImage,
  printedDate,
  renderPdf,
  textWriter,
  writeLines,
  type LabelledLine,
  type Pdf,
  type TextWriter,
} from '../../platform/pdf/index.js';
import type { ReceiptSnapshot } from './fee-receipt.snapshot.js';

const LEFT = 56;
const RIGHT = 539;
const LABEL_WIDTH = 150;
const LOGO_SIZE = 64;
const LOGO_GAP = 12;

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
    { label: 'Amount received', value: receiptAmount(snapshot.amount) },
    { label: 'Total fee payable', value: receiptAmount(snapshot.totalPayableAmount) },
    { label: 'Total paid so far', value: receiptAmount(snapshot.paidAmount) },
    { label: 'Balance', value: receiptAmount(snapshot.balanceAmount) },
  );
  return lines;
}

/**
 * The school's head: its logo at the left when it prints one, and its name with the address and phone number chosen
 * for receipts, centred on the page. Returns with the page ready below both.
 */
function writeHead(
  document: Pdf,
  write: TextWriter,
  institution: ReceiptSnapshot['institution'],
  logo: Buffer | null,
): void {
  const drawn = logo !== null && printableImage(logo);
  if (drawn) {
    document.image(logo, LEFT, LEFT, {
      fit: [LOGO_SIZE, LOGO_SIZE],
      align: 'center',
      valign: 'center',
    });
  }
  // The same room on both sides, so the name stays in the middle of the page beside a logo.
  const inset = drawn ? LOGO_SIZE + LOGO_GAP : 0;
  const centred = { x: LEFT + inset, width: RIGHT - LEFT - 2 * inset, centred: true };

  write(institution.name, { ...centred, y: LEFT, size: 18 });
  document.fillColor('#333333');
  const { address, phone } = institution;
  for (const line of [address, phone && `Phone: ${phone}`]) {
    if (line !== undefined) {
      write(line, { ...centred, y: document.y + 4, size: 10, regular: true });
    }
  }
  document.fillColor('#000000');
  if (drawn) document.y = Math.max(document.y, LEFT + LOGO_SIZE);
}

/**
 * The receipt as a one-page PDF, written from what the receipt froze (DDD 9.9): the same figures and names whenever
 * it is made. A cancelled receipt is stamped with the day it was cancelled and keeps every figure it had. It holds no
 * note and no reason, because a parent can download it. `logo` is the picture of the school's logo, when it prints
 * one; a picture that cannot be drawn is left out. `off` is the layout features switched off per font; a test passes
 * `{}` to show a run that cannot be laid out is written as question marks and does not stop the receipt.
 */
export function renderReceiptPdf(
  snapshot: ReceiptSnapshot,
  cancelledOn: string | null,
  logo: Buffer | null = null,
  off: typeof FEATURES_OFF = FEATURES_OFF,
): Promise<Buffer> {
  const title = `Fee receipt ${snapshot.receiptNo}`;
  return renderPdf({ margin: LEFT, title }, (document) => {
    const write = textWriter(document, off);

    writeHead(document, write, snapshot.institution, logo);
    document.moveDown(0.8);
    document
      .font('Helvetica')
      .fontSize(13)
      .text('Fee receipt', LEFT, document.y, { width: RIGHT - LEFT, align: 'center' });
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
