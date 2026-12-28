import type { Language } from '../../common/i18n/messages.js';
import { RequestContext } from '../../common/request-context/request-context.js';
import { ENGLISH_IMPORT_TEXTS } from './import.texts.en.js';
import { HINDI_IMPORT_TEXTS } from './import.texts.hi.js';
import { KANNADA_IMPORT_TEXTS } from './import.texts.kn.js';
import { TELUGU_IMPORT_TEXTS } from './import.texts.te.js';
import type { ImportTexts } from './import.texts.types.js';

export const IMPORT_TEXTS: Partial<Record<Language, ImportTexts>> = {
  en: ENGLISH_IMPORT_TEXTS,
  hi: HINDI_IMPORT_TEXTS,
  kn: KANNADA_IMPORT_TEXTS,
  te: TELUGU_IMPORT_TEXTS,
};

/** The texts in `language`, the request's (or job's) own when none is given; English where none is written. */
export function importTexts(
  language: Language | undefined = RequestContext.current()?.language,
): ImportTexts {
  return IMPORT_TEXTS[language ?? 'en'] ?? ENGLISH_IMPORT_TEXTS;
}
