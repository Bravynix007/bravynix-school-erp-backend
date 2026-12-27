import { existsSync } from 'node:fs';
import { BASE_FONT, fontFileOf, runsOf, type ScriptFont, printsWhole } from './pdf-fonts.js';

const SCRIPTS: ScriptFont[] = [
  'latinExt',
  'devanagari',
  'bengali',
  'gurmukhi',
  'gujarati',
  'oriya',
  'tamil',
  'telugu',
  'kannada',
  'malayalam',
];

describe('the fonts of a PDF', () => {
  it('has a font file for every script, installed with its package', () => {
    for (const script of SCRIPTS) {
      expect(fontFileOf(script)).toMatch(/noto-sans.*-400-normal\.woff$/);
      expect(existsSync(fontFileOf(script))).toBe(true);
    }
  });

  it('writes Latin-1 text, with its digits, spaces and quotes, in the built-in font', () => {
    expect(runsOf('José Ñandú O’Brien 12-A')).toEqual([
      { font: BASE_FONT, text: 'José Ñandú O’Brien 12-A' },
    ]);
    expect(runsOf('')).toEqual([]);
  });

  it('writes each Indian script in its own font, with the spaces between words in the built-in one', () => {
    expect(runsOf('आशा कुमारी')).toEqual([
      { font: 'devanagari', text: 'आशा' },
      { font: BASE_FONT, text: ' ' },
      { font: 'devanagari', text: 'कुमारी' },
    ]);
    const blocks: [string, ScriptFont][] = [
      ['আশা', 'bengali'],
      ['ਆਸ਼ਾ', 'gurmukhi'],
      ['આશા', 'gujarati'],
      ['ଆଶା', 'oriya'],
      ['ஆஷா', 'tamil'],
      ['ఆశ', 'telugu'],
      ['ಆಶಾ', 'kannada'],
      ['ആശ', 'malayalam'],
    ];
    for (const [text, font] of blocks) expect(runsOf(text)).toEqual([{ font, text }]);
  });

  it('switches font inside a name written in two scripts', () => {
    expect(runsOf('Asha ಆಶಾ')).toEqual([
      { font: BASE_FONT, text: 'Asha ' },
      { font: 'kannada', text: 'ಆಶಾ' },
    ]);
  });

  it('takes the marks of a transliterated name from Latin Extended, composed first', () => {
    // "ā" written as "a" and a combining macron is composed to one letter before it is looked up.
    expect(runsOf('Śrīnivāsa')).toEqual([
      { font: 'latinExt', text: 'Ś' },
      { font: BASE_FONT, text: 'r' },
      { font: 'latinExt', text: 'ī' },
      { font: BASE_FONT, text: 'niv' },
      { font: 'latinExt', text: 'ā' },
      { font: BASE_FONT, text: 'sa' },
    ]);
    expect(runsOf('A\u0304')).toEqual([{ font: 'latinExt', text: '\u0100' }]);
  });

  it('takes the letters under a dot or below from Latin Extended Additional (Kṛṣṇa, Śrīnivāsa)', () => {
    // U+1E5B, U+1E63 and U+1E47 are above U+024F: a range that stops there prints "K???a".
    expect(runsOf('Kṛṣṇa')).toEqual([
      { font: BASE_FONT, text: 'K' },
      { font: 'latinExt', text: 'ṛṣṇ' },
      { font: BASE_FONT, text: 'a' },
    ]);
  });

  it('sends to Helvetica what it writes and the Latin Extended file lacks, and to a question mark what neither has', () => {
    // Œ œ Š š Ž ž € are in Helvetica's Windows ANSI set, so they are set in it and not in the subset.
    expect(runsOf('Œuvre Šimša Žák €')).toEqual([{ font: BASE_FONT, text: 'Œuvre Šimša Žák €' }]);
    // The dotless i and the Vietnamese letters are in no file a receipt carries.
    expect(runsOf('ı ạ')).toEqual([{ font: BASE_FONT, text: '? ?' }]);
  });

  it('keeps a joiner inside the Indian word it shapes, and drops one anywhere else', () => {
    const joined = 'क्\u200dष';
    expect(runsOf(joined)).toEqual([{ font: 'devanagari', text: joined }]);
    expect(runsOf('a\u200db')).toEqual([{ font: BASE_FONT, text: 'ab' }]);
    expect(runsOf('\u200d')).toEqual([]);
  });

  it('writes a rupee sign as Rs. and a line break or tab as a space', () => {
    expect(runsOf('₹500 off\r\nfor ₹ 2\tmonths\n')).toEqual([
      { font: BASE_FONT, text: 'Rs. 500 off for Rs. 2 months ' },
    ]);
  });

  it('turns a letter no font here has into a question mark', () => {
    expect(runsOf('Li 李')).toEqual([{ font: BASE_FONT, text: 'Li ?' }]);
    expect(runsOf('a😀b')).toEqual([{ font: BASE_FONT, text: 'a?b' }]);
  });
});

describe('printsWhole', () => {
  it.each(['12 MG Road?', 'Rao – “Sharma” ₹5', 'Āśā\tಆಶಾ\nಕ್\u200dಷ', ''])(
    'is true of %j',
    (text) => {
      expect(printsWhole(text)).toBe(true);
    },
  );

  it.each(['Road 🏫', '中央路', 'Ñ مكتب'])('is false of %j', (text) => {
    expect(printsWhole(text)).toBe(false);
  });
});
