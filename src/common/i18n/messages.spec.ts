import { ENGLISH_MESSAGES } from './messages.en.js';
import { MESSAGE_CATALOGUES, message, resolveLanguage } from './messages.js';

describe('resolveLanguage', () => {
  it('defaults to English', () => {
    expect(resolveLanguage(undefined)).toBe('en');
    expect(resolveLanguage('fr-FR,de;q=0.8')).toBe('en');
  });

  it('picks the best supported language by quality', () => {
    expect(resolveLanguage('fr;q=0.9,hi-IN;q=0.8,ta;q=0.5')).toBe('hi');
    expect(resolveLanguage('kn')).toBe('kn');
    expect(resolveLanguage('en;q=0.4, te;q=0.9')).toBe('te');
  });

  it('ignores q=0 and treats a malformed weight as 1', () => {
    expect(resolveLanguage('hi;q=0, ta;q=0.2')).toBe('ta');
    expect(resolveLanguage('kn;q=abc, te;q=0.9')).toBe('kn');
  });
});

describe('message', () => {
  it('falls back to English, then to the code itself', () => {
    expect(message('NOT_FOUND', 'ta')).toBe('Not found');
    expect(message('SOME_NEW_CODE')).toBe('SOME_NEW_CODE');
  });
});

const places = (text: string) => (text.match(/\{\w+\}/g) ?? []).toSorted();

describe('every written language', () => {
  it.each(Object.entries(MESSAGE_CATALOGUES))(
    'has every English message in %s, with the same places to fill',
    (_language, catalogue) => {
      expect(Object.keys(catalogue)).toEqual(Object.keys(ENGLISH_MESSAGES));
      for (const [code, text] of Object.entries(catalogue)) {
        expect(text.trim()).not.toBe('');
        expect(places(text)).toEqual(
          places(ENGLISH_MESSAGES[code as keyof typeof ENGLISH_MESSAGES]),
        );
      }
    },
  );

  it.each([
    ['hi', /[\u0900-\u097F]/],
    ['kn', /[\u0C80-\u0CFF]/],
    ['te', /[\u0C00-\u0C7F]/],
  ] as const)('writes %s in its own letters, not English left in place', (language, letters) => {
    const untranslated = Object.values(MESSAGE_CATALOGUES[language]!).filter(
      (text) => !letters.test(text),
    );
    expect(untranslated).toEqual([]);
  });

  it('ends no Hindi sentence on a figure, where the full stop reads as one more digit', () => {
    const onAFigure = Object.values(MESSAGE_CATALOGUES.hi!).filter((text) => /[0-9}]।/.test(text));
    expect(onAFigure).toEqual([]);
  });

  it('fills the places a message names, and leaves one it was not given', () => {
    expect(message('AT_MOST', 'en', { max: '250.00' })).toBe('At most 250.00');
    expect(message('AT_MOST', 'kn', { max: '250.00' })).toBe('ಗರಿಷ್ಠ 250.00');
    expect(message('AT_MOST')).toBe('At most {max}');
  });
});
