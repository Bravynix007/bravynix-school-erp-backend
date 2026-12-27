import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** The built-in font that writes Latin-1 text (and the `Rs.` of an amount). */
export const BASE_FONT = 'Helvetica';

/**
 * The Noto Sans of each script a name may be written in (SIL Open Font License, from the `@fontsource` packages), one
 * regular weight each. Latin letters beyond Latin-1 (the marks of a transliterated name: ā, ṇ, ś) come from Latin
 * Extended. The files are small subsets of one script each, so a run of text is written in one font only.
 */
const FONT_FILES = {
  latinExt: '@fontsource/noto-sans/files/noto-sans-latin-ext-400-normal.woff',
  devanagari:
    '@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-400-normal.woff',
  bengali: '@fontsource/noto-sans-bengali/files/noto-sans-bengali-bengali-400-normal.woff',
  gurmukhi: '@fontsource/noto-sans-gurmukhi/files/noto-sans-gurmukhi-gurmukhi-400-normal.woff',
  gujarati: '@fontsource/noto-sans-gujarati/files/noto-sans-gujarati-gujarati-400-normal.woff',
  oriya: '@fontsource/noto-sans-oriya/files/noto-sans-oriya-oriya-400-normal.woff',
  tamil: '@fontsource/noto-sans-tamil/files/noto-sans-tamil-tamil-400-normal.woff',
  telugu: '@fontsource/noto-sans-telugu/files/noto-sans-telugu-telugu-400-normal.woff',
  kannada: '@fontsource/noto-sans-kannada/files/noto-sans-kannada-kannada-400-normal.woff',
  malayalam: '@fontsource/noto-sans-malayalam/files/noto-sans-malayalam-malayalam-400-normal.woff',
} as const;

export type ScriptFont = keyof typeof FONT_FILES;

/**
 * Layout features switched off for a font. The Gurmukhi and Telugu fonts hold, in `abvm` (above-base marks), a base glyph
 * with no anchor, which is valid OpenType and which HarfBuzz skips, but fontkit 2.0.4 (under pdfkit) reads it and stops
 * with a TypeError, so a name like ਹਰਪ੍ਰੀਤ would never draw. Without `abvm` those names set correctly, and the Noto fonts
 * keep their marks in place through `mark` and `mkmk`.
 */
export const FEATURES_OFF: Readonly<Partial<Record<ScriptFont, Record<string, boolean>>>> = {
  gurmukhi: { abvm: false },
  telugu: { abvm: false },
};

/** A stretch of text written in one font. */
export interface TextRun {
  font: typeof BASE_FONT | ScriptFont;
  text: string;
}

/** The path of a script's font file. */
export function fontFileOf(font: ScriptFont): string {
  return require.resolve(FONT_FILES[font]);
}

/** The Unicode blocks of the Indian scripts, in code point order. */
const INDIC: readonly (readonly [from: number, to: number, font: ScriptFont])[] = [
  [0x0900, 0x097f, 'devanagari'],
  [0x0980, 0x09ff, 'bengali'],
  [0x0a00, 0x0a7f, 'gurmukhi'],
  [0x0a80, 0x0aff, 'gujarati'],
  [0x0b00, 0x0b7f, 'oriya'],
  [0x0b80, 0x0bff, 'tamil'],
  [0x0c00, 0x0c7f, 'telugu'],
  [0x0c80, 0x0cff, 'kannada'],
  [0x0d00, 0x0d7f, 'malayalam'],
];

/**
 * What Helvetica writes beyond Latin-1, from its Windows ANSI set: typographic quotes and dashes (O’Brien, "Rao – Sharma"),
 * Š š Ž ž Œ œ Ÿ, and the signs a name seldom holds but a school may type (€ ™ • † ‡ ‰ ‹ › ƒ ˆ ˜).
 */
const BASE_EXTRAS = new Set([
  0x152, 0x153, 0x160, 0x161, 0x178, 0x17d, 0x17e, 0x192, 0x2c6, 0x2dc, 0x2013, 0x2014, 0x2018,
  0x2019, 0x201a, 0x201c, 0x201d, 0x201e, 0x2020, 0x2021, 0x2022, 0x2026, 0x2030, 0x2039, 0x203a,
  0x20ac, 0x2122,
]);

/** The zero-width joiner and non-joiner, which shape a conjunct inside a word of an Indian script. */
const JOINERS = new Set([0x200c, 0x200d]);

/**
 * Whether the Latin Extended file has the letter. The file is a subset: it holds U+0100 to U+024F and U+1E00 to U+1E9F
 * and U+1EF2 to U+1EFF (the Vietnamese letters of U+1EA0 to U+1EF1 are in another file, which a receipt does not carry),
 * less the dotless i (U+0131), which it lacks.
 */
function hasLatinExt(point: number): boolean {
  if (point === 0x131) return false;
  return (
    (point >= 0x100 && point <= 0x24f) ||
    (point >= 0x1e00 && point <= 0x1e9f) ||
    (point >= 0x1ef2 && point <= 0x1eff)
  );
}

function fontOf(point: number): TextRun['font'] | undefined {
  if (
    (point >= 0x20 && point <= 0x7e) ||
    (point >= 0xa0 && point <= 0xff) ||
    BASE_EXTRAS.has(point)
  ) {
    return BASE_FONT;
  }
  if (hasLatinExt(point)) return 'latinExt';
  return INDIC.find(([from, to]) => point >= from && point <= to)?.[2];
}

/** Text as it is set: composed (`NFC`), a rupee sign written `Rs.` and a line break or a tab as a space. */
function composed(text: string): string {
  return text
    .normalize('NFC')
    .replace(/₹ ?/g, 'Rs. ')
    .replace(/\r\n|[\t\n\r\u2028\u2029]/g, ' ');
}

/** Whether every character of `text` prints: none of them would be written `?`. */
export function printsWhole(text: string): boolean {
  return [...composed(text)].every((symbol) => {
    const point = symbol.codePointAt(0)!;
    return JOINERS.has(point) || fontOf(point) !== undefined;
  });
}

/**
 * Splits text into runs, each in the one font that has its letters: Helvetica for what Latin-1 holds, a Noto Sans for
 * an Indian script or for Latin Extended. Text is composed first (`NFC`) so a transliterated letter is one character. A
 * rupee sign is written `Rs.` (the built-in font has none) and a line break or a tab as a space. A letter no font here
 * has becomes `?`. A joiner stays with the Indian word it is in, and is dropped anywhere else.
 */
export function runsOf(text: string): TextRun[] {
  const runs: TextRun[] = [];
  for (const symbol of composed(text)) {
    const point = symbol.codePointAt(0)!;
    const last = runs.at(-1);
    if (JOINERS.has(point)) {
      if (last && last.font !== BASE_FONT && last.font !== 'latinExt') last.text += symbol;
      continue;
    }
    const font = fontOf(point);
    const wanted = font ?? BASE_FONT;
    const written = font === undefined ? '?' : symbol;
    if (last?.font === wanted) last.text += written;
    else runs.push({ font: wanted, text: written });
  }
  return runs;
}
