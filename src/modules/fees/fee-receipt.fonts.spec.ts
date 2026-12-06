import { existsSync } from 'node:fs';
import { BASE_FONT, fontFileOf, runsOf, type ScriptFont } from './fee-receipt.fonts.js';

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

describe('the fonts of a receipt', () => {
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

  it('keeps a joiner inside the Indian word it shapes, and drops one anywhere else', () => {
    const joined = 'क्\u200dष';
    expect(runsOf(joined)).toEqual([{ font: 'devanagari', text: joined }]);
    expect(runsOf('a\u200db')).toEqual([{ font: BASE_FONT, text: 'ab' }]);
    expect(runsOf('\u200d')).toEqual([]);
  });

  it('turns a letter no font here has into a question mark', () => {
    expect(runsOf('Li 李')).toEqual([{ font: BASE_FONT, text: 'Li ?' }]);
    expect(runsOf('a😀b')).toEqual([{ font: BASE_FONT, text: 'a?b' }]);
  });
});
