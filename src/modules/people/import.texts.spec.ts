import { MESSAGE_CATALOGUES } from '../../common/i18n/messages.js';
import { RequestContext } from '../../common/request-context/request-context.js';
import { ENGLISH_IMPORT_TEXTS } from './import.texts.en.js';
import { KANNADA_IMPORT_TEXTS } from './import.texts.kn.js';
import { IMPORT_TEXTS, importTexts } from './import.texts.js';

type Text = string | ((...args: string[]) => string);

/** A text with each thing it is given marked, so two languages can be seen to say the same things. */
const written = (text: Text) =>
  typeof text === 'string'
    ? text
    : text(...Array.from({ length: text.length }, (_, at) => `<${at}>`));
const marks = (text: string) => [...new Set(text.match(/<\d>/g) ?? [])].toSorted();

describe('the words of an import', () => {
  it('are written in every language the server writes messages in', () => {
    expect(Object.keys(IMPORT_TEXTS)).toEqual(Object.keys(MESSAGE_CATALOGUES));
  });

  it.each(Object.keys(ENGLISH_IMPORT_TEXTS) as (keyof typeof ENGLISH_IMPORT_TEXTS)[])(
    'says %s in Kannada with the facts the English one has',
    (key) => {
      const english = written(ENGLISH_IMPORT_TEXTS[key] as Text);
      const kannada = written(KANNADA_IMPORT_TEXTS[key] as Text);
      expect(kannada).toMatch(/[\u0C80-\u0CFF]/);
      expect(marks(kannada)).toEqual(marks(english));
    },
  );

  it('are those of the language asked for, else of the request, else English', () => {
    expect(importTexts('kn')).toBe(KANNADA_IMPORT_TEXTS);
    expect(importTexts()).toBe(ENGLISH_IMPORT_TEXTS);
    expect(importTexts('hi')).toBe(ENGLISH_IMPORT_TEXTS);
    RequestContext.run({ requestId: 'r', language: 'kn' }, () => {
      expect(importTexts()).toBe(KANNADA_IMPORT_TEXTS);
    });
  });
});
