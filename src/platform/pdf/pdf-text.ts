import PDFDocument from 'pdfkit';
import { BASE_FONT, FEATURES_OFF, fontFileOf, runsOf, type TextRun } from './pdf-fonts.js';

/** The ascender of Helvetica (its AFM). Every run is set on the baseline Helvetica would have, so fonts never step. */
const HELVETICA_ASCENDER = 718;

export type Pdf = InstanceType<typeof PDFDocument>;

/** `2026-06-01` as `01-06-2026`, the way a receipt in India reads. */
export function printedDate(day: string): string {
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

/** A PDF of one or more A4 pages with this margin, drawn by `draw`, as bytes. */
export function renderPdf(
  options: { margin: number; title: string },
  draw: (document: Pdf) => void,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({
      size: 'A4',
      margin: options.margin,
      info: { Title: plain(options.title), Producer: 'School ERP' },
    });
    const parts: Buffer[] = [];
    document.on('data', (part: Buffer) => parts.push(part));
    document.on('end', () => resolve(Buffer.concat(parts)));
    document.on('error', reject);
    draw(document);
    document.end();
  });
}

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

/** Writes text on the page in the font of each of its scripts. */
export type TextWriter = (
  text: string,
  at: { x: number; y: number; width: number; size: number; centred?: boolean; regular?: boolean },
) => void;

/**
 * The words of `text` set into lines no wider than `width`, each as full as it can be. A word wider than a line keeps
 * a line to itself, and the page breaks it.
 */
function linesOf(text: string, width: number, widthOf: (line: string) => number): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const last = lines.at(-1);
    if (last !== undefined && widthOf(`${last} ${word}`) <= width) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else lines.push(word);
  }
  return lines;
}

/**
 * A writer for one document: on one line when the text fits (`width` wraps it when it does not), and every line of a
 * `centred` text is centred by itself. Latin letters are bold unless the text is `regular`. `off` is the layout
 * features switched off per font; a test passes `{}` to show a run that cannot be laid out is written as question marks
 * and does not stop the document.
 */
export function textWriter(document: Pdf, off: typeof FEATURES_OFF = FEATURES_OFF): TextWriter {
  const registered = new Set<string>();
  const widthOf = (runs: SetRun[], size: number) =>
    runs.reduce(
      (sum, run) =>
        sum +
        document.font(run.font).fontSize(size).widthOfString(run.text, { features: run.features }),
      0,
    );
  const line = (runs: SetRun[], left: number, y: number, width: number, size: number) => {
    // A line wrapped over several runs is one pdfkit line wrapper, which keeps the features object of the first run and
    // measures every later run with it: fontkit would meet `abvm` again in a Gurmukhi or Telugu run that follows Latin.
    // So every run is given this one object, holding that run's switches while it is measured and drawn.
    const features: { abvm?: boolean } = {};
    runs.forEach((run, index) => {
      delete features.abvm;
      Object.assign(features, run.features);
      const options = {
        width,
        continued: index < runs.length - 1,
        baseline: (-HELVETICA_ASCENDER * size) / 1000,
        features: features as never,
      };
      document.font(run.font).fontSize(size);
      if (index === 0) document.text(run.text, left, y, options);
      else document.text(run.text, options);
    });
  };
  return (text, { x, y, width, size, centred = false, regular = false }) => {
    const set = (words: string) => {
      const runs = settle(document, registered, words, size, off);
      if (!regular) return runs;
      return runs.map((run) =>
        run.font === 'Helvetica-Bold' ? { ...run, font: 'Helvetica' } : run,
      );
    };
    if (!centred) {
      line(set(text), x, y, width, size);
      return;
    }
    let top = y;
    for (const words of linesOf(text, width, (part) => widthOf(set(part), size))) {
      const runs = set(words);
      const wide = widthOf(runs, size);
      // pdfkit adds a line up word by word, which can come out wider than the line measured whole (the kerning across a
      // space). A line that fits is given room to spare, so it is not broken again and left off centre.
      if (wide > width) line(runs, x, top, width, size);
      else line(runs, x + (width - wide) / 2, top, 2 * width, size);
      top = document.y;
    }
  };
}

/** One line of a receipt: what it is and what it says. */
export interface LabelledLine {
  label: string;
  value: string;
}

/** Writes the lines down the page from where it stands, each label in grey with its value beside it. */
export function writeLines(
  document: Pdf,
  write: TextWriter,
  lines: readonly LabelledLine[],
  { left, right, labelWidth }: { left: number; right: number; labelWidth: number },
): void {
  for (const { label, value } of lines) {
    const top = document.y;
    document.font('Helvetica').fontSize(11).fillColor('#555555').text(label, left, top, {
      width: labelWidth,
    });
    document.fillColor('#000000');
    write(value, { x: left + labelWidth, y: top, width: right - left - labelWidth, size: 11 });
    document.moveDown(0.6);
  }
}
