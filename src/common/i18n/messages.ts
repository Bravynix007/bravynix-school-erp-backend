import { ENGLISH_MESSAGES, type Messages } from './messages.en.js';
import { HINDI_MESSAGES } from './messages.hi.js';
import { KANNADA_MESSAGES } from './messages.kn.js';
import { TELUGU_MESSAGES } from './messages.te.js';

/**
 * User-facing messages per result code, in the 7 PRD languages (API design 7.1). A language has either every message
 * or none, and one with none gets English.
 */
export const SUPPORTED_LANGUAGES = ['en', 'hi', 'kn', 'ml', 'mr', 'ta', 'te'] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];

/** The languages the messages are written in. */
export const MESSAGE_CATALOGUES: Partial<Record<Language, Messages>> = {
  en: ENGLISH_MESSAGES,
  hi: HINDI_MESSAGES,
  kn: KANNADA_MESSAGES,
  te: TELUGU_MESSAGES,
};

export function resolveLanguage(acceptLanguage: string | undefined): Language {
  if (!acceptLanguage) return 'en';
  const tags = acceptLanguage
    .split(',')
    .map((part) => {
      const [tag = '', q] = part.trim().split(';q=');
      const weight = q === undefined ? 1 : Number(q);
      // A malformed weight counts as 1; q=0 means "not acceptable" (RFC 9110 12.4.2).
      return { lang: tag.toLowerCase().split('-')[0], q: Number.isFinite(weight) ? weight : 1 };
    })
    .filter((t) => t.q > 0)
    .toSorted((a, b) => b.q - a.q);
  const match = tags.find((t) => (SUPPORTED_LANGUAGES as readonly string[]).includes(t.lang ?? ''));
  return (match?.lang as Language | undefined) ?? 'en';
}

/** A code's message in a language, with `values` put where it names them. An unknown code is its own message. */
export function message(
  code: string,
  language: Language = 'en',
  values: Readonly<Record<string, string>> = {},
): string {
  const catalogue: Readonly<Record<string, string>> =
    MESSAGE_CATALOGUES[language] ?? ENGLISH_MESSAGES;
  return (catalogue[code] ?? code).replace(
    /\{(\w+)\}/g,
    (whole, name: string) => values[name] ?? whole,
  );
}
