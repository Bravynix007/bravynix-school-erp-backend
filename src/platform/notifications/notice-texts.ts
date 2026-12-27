import type { Language } from '../../common/i18n/messages.js';
import type { NoticeCatalogue, NoticeKey, NoticeTemplate, NoticeText } from './notice-templates.js';
import { ENGLISH_NOTICES } from './notice-texts.en.js';
import { HINDI_NOTICES } from './notice-texts.hi.js';
import { KANNADA_NOTICES } from './notice-texts.kn.js';
import { TELUGU_NOTICES } from './notice-texts.te.js';
import { fitTitle } from './notifications.rules.js';

/** The languages alerts are written in. A language without its texts gets the English ones. */
export const NOTICE_CATALOGUES: Partial<Record<Language, NoticeCatalogue>> = {
  en: ENGLISH_NOTICES,
  hi: HINDI_NOTICES,
  kn: KANNADA_NOTICES,
  te: TELUGU_NOTICES,
};

/** Whether alerts have their own words in this language. */
export function writtenIn(language: string): Language {
  return Object.hasOwn(NOTICE_CATALOGUES, language) ? (language as Language) : 'en';
}

function write<K extends NoticeKey>(
  catalogue: NoticeCatalogue,
  template: NoticeTemplate<K>,
): NoticeText {
  const text = catalogue[template.key](template.params);
  // A title can carry words someone typed, so it is cut to fit in every language.
  return { title: fitTitle(text.title), body: text.body };
}

/** The text of an alert and the template it came from, in English: what a module puts into the notice it asks for. */
export function noticeText<K extends NoticeKey>(
  key: K,
  params: NoticeTemplate<K>['params'],
): NoticeText & { template: NoticeTemplate } {
  const template = { key, params } as NoticeTemplate<K>;
  return { ...write(ENGLISH_NOTICES, template), template: template as NoticeTemplate };
}

/**
 * A notice's text in a language. It keeps the text the notice carries when the notice has no template (typed by a
 * person, or queued before there were templates), when the language has no texts, or when the key is one this
 * version does not know.
 */
export function textIn(
  notice: NoticeText & { template?: NoticeTemplate | null },
  language: string,
): NoticeText {
  const written = writtenIn(language);
  const catalogue = NOTICE_CATALOGUES[written];
  const { template } = notice;
  if (written === 'en' || !catalogue || !template || !Object.hasOwn(catalogue, template.key)) {
    return { title: notice.title, body: notice.body };
  }
  return write(catalogue, template);
}
