import { paymentModeName } from '../../common/money/payment-modes.js';
import { toIstDate, toIstTime } from '../../common/time/clock.js';
import {
  printedDate,
  renderPdf,
  textWriter,
  writeLines,
  type LabelledLine,
} from '../../platform/pdf/index.js';
import { rupees } from './due.rules.js';
import { RECEIPT_LOGO } from './receipt-logo.js';

const LEFT = 56;
const RIGHT = 539;
const LABEL_WIDTH = 150;
const LOGO_SIZE = 56;

/**
 * Who the receipt is from. The name is the deployment's (`RECEIPT_ISSUER_NAME`). The email, phone and address are what
 * the due kept when its receipt was issued; `RECEIPT_ISSUER_EMAIL`, `_PHONE` and `_ADDRESS` print only until details
 * are saved in the console. A part that is not set is not printed.
 */
export interface ReceiptIssuer {
  name: string;
  phone?: string;
  email?: string;
  address?: string;
}

/** What a receipt of a paid platform due says. */
export interface PlatformReceipt {
  issuer: ReceiptIssuer;
  invoiceNo: string;
  /** When the due was marked paid, the same on every download. */
  issuedAt: Date;
  societyName: string;
  institutionName: string;
  periodStartDate: string;
  periodEndDate: string;
  studentCount: number;
  ratePerStudentAmount: string;
  baseAmount: string;
  adjustmentAmount: string;
  adjustmentNote: string | null;
  totalAmount: string;
  paidDate: string;
  paymentMode: number;
  paymentReference: string | null;
}

/** `-1234.50` as `- Rs. 1,234.50`: the built-in font has no rupee sign. */
export function receiptAmount(amount: string): string {
  const negative = amount.startsWith('-');
  return `${negative ? '- ' : ''}Rs. ${rupees(negative ? amount.slice(1) : amount).slice(1)}`;
}

/** The lines of the receipt, in order. */
export function platformReceiptLines(receipt: PlatformReceipt): LabelledLine[] {
  const lines: LabelledLine[] = [
    { label: 'Invoice no.', value: receipt.invoiceNo },
    {
      label: 'Issued on',
      value: `${printedDate(toIstDate(receipt.issuedAt))}, ${toIstTime(receipt.issuedAt)} IST`,
    },
    { label: 'Received from', value: receipt.societyName },
    { label: 'Institution', value: receipt.institutionName },
    {
      label: 'Period',
      value: `${printedDate(receipt.periodStartDate)} to ${printedDate(receipt.periodEndDate)}`,
    },
    {
      label: 'Students',
      value: `${receipt.studentCount.toString()} x ${receiptAmount(receipt.ratePerStudentAmount)} = ${receiptAmount(receipt.baseAmount)}`,
    },
  ];
  if (receipt.adjustmentAmount !== '0.00') {
    lines.push({ label: 'Adjustment', value: receiptAmount(receipt.adjustmentAmount) });
    if (receipt.adjustmentNote !== null) {
      lines.push({ label: 'Adjustment note', value: receipt.adjustmentNote });
    }
  }
  lines.push(
    { label: 'Amount paid', value: receiptAmount(receipt.totalAmount) },
    { label: 'Date of payment', value: printedDate(receipt.paidDate) },
    { label: 'Payment mode', value: paymentModeName(receipt.paymentMode) },
  );
  if (receipt.paymentReference !== null) {
    lines.push({ label: 'Reference', value: receipt.paymentReference });
  }
  return lines;
}

/** The receipt as a one-page PDF. It is a receipt of money and not a tax invoice (BravyNix, 26 Dec 2026). */
export function renderPlatformReceipt(receipt: PlatformReceipt): Promise<Buffer> {
  const title = `Receipt ${receipt.invoiceNo}`;
  return renderPdf({ margin: LEFT, title }, (document) => {
    const write = textWriter(document);
    const { name, phone, email, address } = receipt.issuer;

    document.image(RECEIPT_LOGO, LEFT, LEFT, { width: LOGO_SIZE, height: LOGO_SIZE });
    const beside = LEFT + LOGO_SIZE + 14;
    write(name, { x: beside, y: LEFT + 6, width: RIGHT - beside, size: 20 });
    const contact = [phone, email].filter((part) => part !== undefined).join('  |  ');
    document.fillColor('#555555');
    for (const line of [contact, address ?? '']) {
      if (line !== '')
        write(line, { x: beside, y: document.y + 2, width: RIGHT - beside, size: 10 });
    }

    document.y = Math.max(document.y, LEFT + LOGO_SIZE) + 24;
    document
      .font('Helvetica')
      .fontSize(14)
      .fillColor('#000000')
      .text('Payment receipt', LEFT, document.y, { width: RIGHT - LEFT, align: 'center' });
    document.moveDown(1);
    document.moveTo(LEFT, document.y).lineTo(RIGHT, document.y).stroke();
    document.moveDown(1);

    writeLines(document, write, platformReceiptLines(receipt), {
      left: LEFT,
      right: RIGHT,
      labelWidth: LABEL_WIDTH,
    });

    document.moveDown(2);
    document
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#555555')
      .text('This receipt is made by computer and needs no signature.', LEFT, document.y, {
        width: RIGHT - LEFT,
        align: 'center',
      });
  });
}
