import PDFDocument from 'pdfkit';
import { JPEG, png } from '../../../test/support/images.js';
import { plain, printedDate, settle } from '../../platform/pdf/index.js';
import { receiptLines, renderReceiptPdf } from './fee-receipt.pdf.js';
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
    expect(printedDate('2026-06-01')).toBe('01-06-2026');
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
      { label: 'Amount received', value: 'Rs. 6,000.00' },
      { label: 'Total fee payable', value: 'Rs. 30,000.00' },
      { label: 'Total paid so far', value: 'Rs. 8,000.00' },
      { label: 'Balance', value: 'Rs. 22,000.00' },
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

  it('hands a name in an Indian script on as written, for the page to set in its own font', () => {
    const lines = receiptLines({ ...snapshot, student: { ...snapshot.student, name: 'आशा राव' } });
    expect(lines.find((line) => line.label === 'Student')?.value).toBe('आशा राव');
  });

  it('renders a PDF, and a longer one when the receipt is cancelled', async () => {
    const active = await renderReceiptPdf(snapshot, null);
    const cancelled = await renderReceiptPdf(snapshot, '2026-06-02');
    expect(active.subarray(0, 5).toString()).toBe('%PDF-');
    expect(cancelled.subarray(0, 5).toString()).toBe('%PDF-');
    expect(cancelled.length).toBeGreaterThan(active.length);
  });

  it('uses no embedded font for Latin text, and a Noto Sans for each Indian script a name is written in', async () => {
    const latin = (await renderReceiptPdf(snapshot, null)).toString('latin1');
    expect(latin).not.toMatch(/NotoSans/);
    const named = await renderReceiptPdf(
      {
        ...snapshot,
        institution: { name: 'श्री सरस्वती विद्या मंदिर', code: 'SSV' },
        student: { ...snapshot.student, name: 'ಆಶಾ ರಾವ್ அருள்மொழி Śrīnivāsa' },
      },
      null,
    );
    const fonts = named.toString('latin1');
    for (const font of ['NotoSansDevanagari', 'NotoSansKannada', 'NotoSansTamil', 'NotoSans-']) {
      expect(fonts).toContain(font);
    }
  });

  it('draws a name in every script, the Gurmukhi and Telugu conjuncts that stopped fontkit among them', async () => {
    const names = [
      'ਹਰਪ੍ਰੀਤ ਸਿੰਘ',
      'ਗੁਰਪ੍ਰੀਤ ਕੌਰ',
      'ਸਿੰਘ',
      'శ్రీనివాస్ రెడ్డి',
      'శ్రీనివాస్',
      'లక్ష్మి',
      'आशा कुमारी',
      'অনন্যা রায়',
      'અનન્યા પટેલ',
      'ଅନନ୍ୟା ଦାସ',
      'அருள்மொழி',
      'ಅನನ್ಯಾ ರಾವ್',
      'അനന്യ നായർ',
      'Kṛṣṇa Œuvre Šimša',
    ];
    for (const name of names) {
      const pdf = await renderReceiptPdf(
        { ...snapshot, student: { ...snapshot.student, name } },
        '2026-06-02',
      );
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    }
  });

  // pdfkit measures the later runs of a line with the features of the first, so these once stopped fontkit (`abvm`).
  it.each([
    ['Guru Nanak Public School, ਪੰਜਾਬ', 'NotoSansGurmukhi'],
    ['DAV School ਅੰਮ੍ਰਿਤਸਰ', 'NotoSansGurmukhi'],
    ['Harpreet (ਹਰਪ੍ਰੀਤ) Singh', 'NotoSansGurmukhi'],
    ['Sri Chaitanya (శ్రీ చైతన్య)', 'NotoSansTelugu'],
    ['Sri శ్రీనివాస్ Reddy', 'NotoSansTelugu'],
    ['A தமிழ் ਪੰਜਾਬ', 'NotoSansGurmukhi'],
    [
      `${'Guru Nanak Public School '.repeat(4)}ਅੰਮ੍ਰਿਤਸਰ ${'శ్రీ చైతన్య '.repeat(6)}`,
      'NotoSansTelugu',
    ],
  ])('draws %s, which starts in one script and goes on in another', async (name, font) => {
    const pdf = await renderReceiptPdf(
      {
        ...snapshot,
        institution: { ...snapshot.institution, name },
        student: { ...snapshot.student, name },
      },
      null,
    );
    expect(pdf.toString('latin1')).toContain(font);
  });

  it('sets a Gurmukhi and a Telugu name in their own fonts, with no question mark', () => {
    const cases: [string, string][] = [
      ['ਹਰਪ੍ਰੀਤ ਸਿੰਘ', 'noto-gurmukhi'],
      ['శ్రీనివాస్ రెడ్డి', 'noto-telugu'],
    ];
    for (const [name, font] of cases) {
      const set = settle(new PDFDocument(), new Set(), name, 11);
      expect(set.map((run) => run.text).join('')).toBe(name);
      expect(set.filter((run) => run.text.trim() !== '').map((run) => run.font)).toEqual(
        name.split(' ').map(() => font),
      );
    }
  });

  it('writes a run its font cannot lay out as question marks in Helvetica, and still draws the receipt', async () => {
    // With `abvm` left on, fontkit 2.0.4 throws on these two scripts; that is the fault the fallback is for.
    const set = settle(new PDFDocument(), new Set(), 'ਹਰਪ੍ਰੀਤ', 11, {});
    expect(set).toEqual([{ text: '?'.repeat(7), font: 'Helvetica-Bold', features: undefined }]);
    const pdf = await renderReceiptPdf(
      { ...snapshot, student: { ...snapshot.student, name: 'శ్రీనివాస్ Asha' } },
      null,
      null,
      {},
    );
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).not.toMatch(/NotoSansTelugu/);
  });

  it('does not stop at a letter no font has, and wraps a long name inside the page', async () => {
    const pdf = await renderReceiptPdf(
      {
        ...snapshot,
        student: { ...snapshot.student, name: `李 ${'Venkata Subramanian '.repeat(6)}` },
      },
      null,
    );
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).not.toMatch(/NotoSans/);
  });

  it.each([
    ['a JPEG logo', JPEG],
    ['a PNG logo with transparency', png()],
    ['a PNG logo without', png({ colorType: 2 })],
  ])('draws %s at the head of the receipt', async (_name, logo) => {
    const pdf = await renderReceiptPdf(snapshot, null, logo);
    expect(pdf.toString('latin1')).toContain('/Subtype /Image');
  });

  it.each([
    ['a WebP picture', Buffer.from('RIFF0000WEBPVP8 ')],
    ['a damaged PNG', png({ lines: Buffer.alloc(3) })],
  ])('makes the receipt without the logo when it is %s', async (_name, logo) => {
    const pdf = await renderReceiptPdf(snapshot, null, logo);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).not.toContain('/Subtype /Image');
  });

  it('prints the address and phone number the receipt froze, with or without a logo', async () => {
    const institution = {
      ...snapshot.institution,
      address: `12 Temple Road, ${'Jayanagar Fourth Block, '.repeat(8)}Bengaluru 560041`,
      phone: '+91 90000 00000',
    };
    const bare = await renderReceiptPdf(snapshot, null);
    for (const logo of [null, png()]) {
      const pdf = await renderReceiptPdf({ ...snapshot, institution }, null, logo);
      expect(pdf.length).toBeGreaterThan(bare.length);
    }
  });
});

/** A line of text as it is set on the page, or the rule under the head. */
interface Placed {
  text: string;
  left: number;
  right: number;
  top: number;
}

/** pdfkit's own way of setting one line of text: where each is put is read from what it is asked. */
type Page = InstanceType<typeof PDFDocument>;
type Fragment = (
  this: Page,
  text: string,
  x: number,
  y: number,
  options: PDFKit.Mixins.TextOptions & { lineWidth: number; textWidth: number },
) => void;
const SET_LINE = '_fragment';

/** Where the head and the title of a receipt are set, down to the rule under them. */
async function headOf(
  institution: ReceiptSnapshot['institution'],
  logo: Buffer | null,
): Promise<{ lines: Placed[]; rule: number }> {
  const pages = PDFDocument.prototype as unknown as Record<typeof SET_LINE, Fragment>;
  const draw = pages[SET_LINE];
  const lines: Placed[] = [];
  vi.spyOn(pages, SET_LINE).mockImplementation(function (this: Page, text, x, top, options) {
    const centring = options.align === 'center' ? (options.lineWidth - options.textWidth) / 2 : 0;
    const left = x + centring;
    lines.push({ text, left, right: left + this.widthOfString(text, options), top });
    draw.call(this, text, x, top, options);
  });
  const ruled = vi.spyOn(PDFDocument.prototype, 'moveTo');
  await renderReceiptPdf({ ...snapshot, institution }, null, logo);
  const rule = ruled.mock.calls[0]![1] as number;
  vi.restoreAllMocks();
  return {
    lines: lines.slice(0, lines.findIndex((line) => line.text === 'Fee receipt') + 1),
    rule,
  };
}

describe('the head of a receipt', () => {
  const MIDDLE = (56 + 539) / 2;
  const PAGE = { left: 56, right: 539, under: 0 };
  /** The room beside the logo, as much on the other side, and where the logo ends. */
  const BESIDE = { left: 56 + 64 + 12, right: 539 - 64 - 12, under: 56 + 64 };
  const SHORT = { name: 'GPS', code: 'GPS' };
  const LONG = {
    name: 'Sri Venkateshwara Vidyalaya Higher Primary and High School for Girls and Boys',
    code: 'SVV',
    address:
      'Number 12, Temple Road, Fourth Block, Jayanagar, near the old lake and the market, Bengaluru 560041',
    phone: '+91 00000 00000',
  };

  it.each([
    ['a short name alone', SHORT, null, PAGE],
    ['a short name beside a logo', SHORT, png(), BESIDE],
    ['a name, an address and a number that wrap', LONG, null, PAGE],
    ['the same beside a logo', LONG, png(), BESIDE],
  ])('is centred, and clear of the logo and of itself: %s', async (_name, school, logo, room) => {
    const { lines, rule } = await headOf(school, logo);
    for (const line of lines) {
      expect((line.left + line.right) / 2).toBeCloseTo(MIDDLE, 0);
      expect(line.left).toBeGreaterThanOrEqual(room.left);
      expect(line.right).toBeLessThanOrEqual(room.right);
    }
    const tops = lines.map((line) => line.top);
    expect(tops).toEqual([...new Set(tops)].toSorted((a, b) => a - b));
    expect(lines.at(-1)!.top).toBeGreaterThan(room.under);
    expect(rule).toBeGreaterThan(lines.at(-1)!.top);
  });

  it('keeps a line that only just fits beside the logo whole, and in the middle', async () => {
    // Its first six words measure just under the room beside the logo, and just over when added word by word.
    const name = 'High No. Shree Mandir Temple Primary Girls Shree';
    const { lines } = await headOf({ name, code: 'HNS' }, png());
    expect(lines.map((line) => line.text)).toEqual([
      'High No. Shree Mandir Temple Primary',
      'Girls Shree',
      'Fee receipt',
    ]);
    for (const line of lines) expect((line.left + line.right) / 2).toBeCloseTo(MIDDLE, 0);
  });
});
