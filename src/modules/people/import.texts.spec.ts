import { MESSAGE_CATALOGUES } from '../../common/i18n/messages.js';
import { RequestContext } from '../../common/request-context/request-context.js';
import { quoted } from './import.rules.js';
import { ENGLISH_IMPORT_TEXTS } from './import.texts.en.js';
import { KANNADA_IMPORT_TEXTS } from './import.texts.kn.js';
import { IMPORT_TEXTS, importTexts } from './import.texts.js';

type Text = string | ((...args: string[]) => string);

/** A text with each thing it is given marked, so two languages can be seen to say the same things. */
const written = (text: Text, given: (mark: string) => string = (mark) => mark) =>
  typeof text === 'string'
    ? text
    : text(...Array.from({ length: text.length }, (_, at) => given(`<${at}>`)));
const marks = (text: string) => [...new Set(text.match(/<\d>/g) ?? [])].toSorted();

describe('the words of an import', () => {
  it('are written in every language the server writes messages in', () => {
    expect(Object.keys(IMPORT_TEXTS)).toEqual(Object.keys(MESSAGE_CATALOGUES));
  });

  describe.each([
    ['hi', /[\u0900-\u097F]/],
    ['kn', /[\u0C80-\u0CFF]/],
    ['te', /[\u0C00-\u0C7F]/],
  ] as const)('in %s', (language, letters) => {
    it.each(Object.keys(ENGLISH_IMPORT_TEXTS) as (keyof typeof ENGLISH_IMPORT_TEXTS)[])(
      'says %s with the facts the English one has',
      (key) => {
        const english = written(ENGLISH_IMPORT_TEXTS[key] as Text);
        const translated = written(IMPORT_TEXTS[language]![key] as Text);
        expect(translated).toMatch(letters);
        expect(marks(translated)).toEqual(marks(english));
        // A Hindi full stop right after a figure reads as one more digit of it.
        expect(translated).not.toMatch(/[0-9>]।/);
      },
    );
  });

  // The rules of a row quote what was typed before they hand it over.
  it.each(Object.entries(IMPORT_TEXTS))('add no quote marks of their own in %s', (_, texts) => {
    for (const text of Object.values(texts) as Text[]) {
      expect(written(text, quoted)).not.toMatch(/['"‘“]'<|>'['"’”]/);
    }
  });

  // Class names usually end in a figure, and the list may or may not be cut short.
  it.each(Object.entries(IMPORT_TEXTS))(
    'never end a list of choices on a figure in %s',
    (_, texts) => {
      for (const more of [false, true]) {
        const said = texts.writeOneOf('Class 1, Class 2', more);
        expect(said).toContain('Class 1, Class 2');
        expect(said).not.toMatch(/[0-9]।/);
      }
    },
  );

  it('are those of the language asked for, else of the request, else English', () => {
    expect(importTexts('kn')).toBe(KANNADA_IMPORT_TEXTS);
    expect(importTexts()).toBe(ENGLISH_IMPORT_TEXTS);
    expect(importTexts('ta')).toBe(ENGLISH_IMPORT_TEXTS);
    RequestContext.run({ requestId: 'r', language: 'kn' }, () => {
      expect(importTexts()).toBe(KANNADA_IMPORT_TEXTS);
    });
  });
});
