import { SUPPORTED_LANGUAGES } from '../../common/i18n/messages.js';
import type { NoticeTemplate } from './notice-templates.js';
import { ENGLISH_NOTICES } from './notice-texts.en.js';
import { NOTICE_CATALOGUES, noticeText, textIn, writtenIn } from './notice-texts.js';
import { MAX_TITLE } from './notifications.rules.js';

const holiday = {
  change: 'created',
  isHoliday: true,
  title: 'Deepavali',
  startDate: '2026-11-08',
  endDate: '2026-11-08',
  venue: null,
} as const;

describe('noticeText', () => {
  it('writes the English text and keeps what it was made from', () => {
    expect(noticeText('attendance.absent', { firstName: 'Meera', date: '2026-11-16' })).toEqual({
      title: 'Marked absent',
      body: 'Meera was marked absent on 16 Nov 2026.',
      template: { key: 'attendance.absent', params: { firstName: 'Meera', date: '2026-11-16' } },
    });
  });

  it('keeps a template plain enough for the job record', () => {
    const { template } = noticeText('events.notice', holiday);
    expect(JSON.parse(JSON.stringify(template))).toEqual(template);
  });

  it('cuts a title made long by what someone typed', () => {
    const { title } = noticeText('events.notice', { ...holiday, title: 'ಅ'.repeat(MAX_TITLE) });
    expect([...title]).toHaveLength(MAX_TITLE);
    expect(title.startsWith('Holiday: ಅ')).toBe(true);
    expect(title.endsWith('…')).toBe(true);
  });
});

describe('textIn', () => {
  const stored = noticeText('fees.overdue_list', { students: 2 });
  const english = { title: 'Fees overdue', body: '2 students have a fee overdue.' };

  afterEach(() => {
    delete NOTICE_CATALOGUES.hi;
  });

  it('writes a language from its own texts', () => {
    NOTICE_CATALOGUES.hi = {
      ...ENGLISH_NOTICES,
      'fees.overdue_list': ({ students }) => ({ title: 'hi', body: `hi ${students.toString()}` }),
    };
    expect(writtenIn('hi')).toBe('hi');
    expect(textIn(stored, 'hi')).toEqual({ title: 'hi', body: 'hi 2' });
  });

  it('keeps the English text for a language that has none yet', () => {
    for (const language of [...SUPPORTED_LANGUAGES, 'fr', 'constructor']) {
      expect(writtenIn(language)).toBe('en');
      expect(textIn(stored, language)).toEqual(english);
    }
  });

  it('keeps the carried text of a notice with no template, or one this version does not know', () => {
    NOTICE_CATALOGUES.hi = ENGLISH_NOTICES;
    const typed = { title: 'Sports day', body: 'Come at nine.' };
    expect(textIn(typed, 'hi')).toEqual(typed);
    expect(textIn({ ...typed, template: null }, 'hi')).toEqual(typed);
    const unknown = { key: 'fees.refunded', params: {} } as unknown as NoticeTemplate;
    expect(textIn({ ...typed, template: unknown }, 'hi')).toEqual(typed);
  });
});

type Case = [ReturnType<typeof noticeText>, string];

describe('the alerts no job test reads', () => {
  const institutionName = 'Sunrise School';
  it.each<Case>([
    [
      noticeText('ai.cap', { institutionName, reached: true }),
      'Parents at Sunrise School cannot ask the assistant more questions until next month. Ask BravyNix if the limit should be raised.',
    ],
    [
      noticeText('ai.cap', { institutionName, reached: false }),
      "Questions to the assistant at Sunrise School have reached 80% of this month's limit.",
    ],
    ...['Wrong answer', 'Suspicious or unsafe', 'Other'].map((reason, at): Case => [
      noticeText('ai.report', { institutionName, reason: at + 1 }),
      `A parent reported an answer of the assistant at Sunrise School (${reason}). Open AI reports to see it.`,
    ]),
    [
      noticeText('people.admin_access', { granted: true, institutionName: '' }),
      'You are now an Admin of the school.',
    ],
    [
      noticeText('people.admin_access', { granted: false, institutionName: '' }),
      'You are no longer an Admin of the school.',
    ],
  ])('writes %o', (alert, body) => {
    expect(alert.body).toBe(body);
  });
});
