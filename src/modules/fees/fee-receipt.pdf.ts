import PDFDocument from 'pdfkit';
import { BASE_FONT, FEATURES_OFF, fontFileOf, runsOf, type TextRun } from './fee-receipt.fonts.js';
import type { ReceiptSnapshot } from './fee-receipt.snapshot.js';

const MODE_NAMES: Readonly<Record<number, string>> = {
  1: 'Cash',
  2: 'Bank transfer',
  3: 'UPI',
  4: 'Cheque',
};

/** The ascender of Helvetica (its AFM). Every run is set on the baseline Helvetica would have, so fonts never step. */
const HELVETICA_ASCENDER = 718;

const LEFT = 56;
const RIGHT = 539;
const LABEL_WIDTH = 150;

/** `2026-06-01` as `01-06-2026`, the way a receipt in India reads. */
export function receiptDate(day: string): string {
  const [year, month, date] = day.split('-');
  return `${date}-${month}-${year}`;
}

/**
 * Text a PDF's metadata can hold: anything outside Latin-1 becomes `?`. What the page shows is not held to this; it is
 * written in the font of each script (`runsOf`).
 */
export function plain(text: string): string {
  return text.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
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
  return lines;
}

export type Pdf = InstanceType<typeof PDFDocument>;

/** The name of the font a run is set in, registering a Noto Sans with the document the first time it is used. */
function fontNameOf(document: Pdf, registered: Set<string>, run: TextRun): string {
  if (run.font === BASE_FONT) return 'Helvetica-Bold';
  const name = `noto-${run.font}`;
  if (!registered.has(name)) {
    document.registerFont(name, fontFileOf(run.font));
    registered.add(name);
  }
  return name;
}

/** A run as it is set: its text, the registered font and the layout features switched off for it. */
export interface SetRun {
  text: string;
  font: string;
  /**
   * pdfkit types `features` as a list of features to turn on, and hands the value to fontkit, which also takes an object
   * that turns features off.
   */
  features: never;
}

/**
 * The runs of `text` as they will be set. A run whose font cannot lay it out (a fault in a font or in fontkit) is set as
 * question marks in Helvetica instead, so one name can never keep a receipt from being drawn.
 */
export function settle(
  document: Pdf,
  registered: Set<string>,
  text: string,
  size: number,
  off: typeof FEATURES_OFF = FEATURES_OFF,
): SetRun[] {
  return runsOf(text).map((run) => {
    const font = fontNameOf(document, registered, run);
    const features = (run.font === BASE_FONT ? undefined : off[run.font]) as never;
    try {
      document.font(font).fontSize(size).widthOfString(run.text, { features });
      return { text: run.text, font, features };
    } catch {
      return {
        text: '?'.repeat([...run.text].length),
        font: 'Helvetica-Bold',
        features: undefined as never,
      };
    }
  });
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
    const registered = new Set<string>();
    /** Writes `text` in the font of each of its scripts, on one line when it fits (`width` wraps it when it does not). */
    const write = (
      text: string,
      x: number,
      y: number,
      width: number,
      size: number,
      centred = false,
    ): void => {
      const runs = settle(document, registered, text, size, off);
      let left = x;
      if (centred) {
        const wide = runs.reduce(
          (sum, run) =>
            sum +
            document
              .font(run.font)
              .fontSize(size)
              .widthOfString(run.text, { features: run.features }),
          0,
        );
        if (wide < width) left = x + (width - wide) / 2;
      }
      runs.forEach((run, index) => {
        const options = {
          width,
          continued: index < runs.length - 1,
          baseline: (-HELVETICA_ASCENDER * size) / 1000,
          features: run.features,
        };
        document.font(run.font).fontSize(size);
        if (index === 0) document.text(run.text, left, y, options);
        else document.text(run.text, options);
      });
    };

    write(snapshot.institution.name, LEFT, document.y, RIGHT - LEFT, 18, true);
    document.moveDown(0.3).font('Helvetica').fontSize(13).text('Fee receipt', { align: 'center' });
    document.moveDown(1);
    document.moveTo(LEFT, document.y).lineTo(RIGHT, document.y).stroke();
    document.moveDown(1);

    for (const { label, value } of receiptLines(snapshot)) {
      const top = document.y;
      document.font('Helvetica').fontSize(11).fillColor('#555555').text(label, LEFT, top, {
        width: LABEL_WIDTH,
      });
      document.fillColor('#000000');
      write(value, LEFT + LABEL_WIDTH, top, RIGHT - LEFT - LABEL_WIDTH, 11);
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
