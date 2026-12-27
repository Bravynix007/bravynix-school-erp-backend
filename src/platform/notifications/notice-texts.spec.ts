import { MESSAGE_CATALOGUES, SUPPORTED_LANGUAGES } from '../../common/i18n/messages.js';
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
    const unwritten = SUPPORTED_LANGUAGES.filter((language) => !(language in NOTICE_CATALOGUES));
    for (const language of [...unwritten, 'en', 'fr', 'constructor']) {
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

// A language is offered whole: the app shows its screens in it, so the server answers and alerts in it too.
it('writes alerts in every language it writes messages in', () => {
  expect(Object.keys(NOTICE_CATALOGUES)).toEqual(Object.keys(MESSAGE_CATALOGUES));
});

const reported = (reason: string) =>
  `Sunrise School ನಲ್ಲಿ ಒಬ್ಬ ಪೋಷಕರು ಸಹಾಯಕದ ಉತ್ತರದ ಬಗ್ಗೆ ವರದಿ ಮಾಡಿದ್ದಾರೆ (${reason}). ನೋಡಲು "AI ವರದಿಗಳು" ತೆರೆಯಿರಿ.`;

// Each alert whole, so one that says the opposite (added for removed, given for taken away) cannot pass.
describe('the Kannada alerts', () => {
  const meera = { studentName: 'Meera' };
  const paper = { examName: 'Term 1', subjectName: 'Maths' };
  const sheet = { ...paper, sectionLabel: '5 A' };
  const institutionName = 'Sunrise School';

  type Alert = [NoticeTemplate, title: string, body: string];
  const alerts: Alert[] = [
    [
      { key: 'attendance.absent', params: { firstName: 'Meera', date: '2026-11-16' } },
      'ಗೈರು ಎಂದು ಗುರುತಿಸಲಾಗಿದೆ',
      '16 ನವೆಂಬರ್ 2026 ರಂದು Meera ಅವರನ್ನು ಗೈರು ಎಂದು ಗುರುತಿಸಲಾಗಿದೆ.',
    ],
    [
      { key: 'diary.entry', params: { subjectName: 'Maths', date: '2026-01-02' } },
      'ಹೊಸ ಡೈರಿ ನಮೂದು',
      'Maths: 2 ಜನವರಿ 2026 ರ ಡೈರಿ ನಮೂದು.',
    ],
    [
      { key: 'fees.due_soon', params: { ...meera, dueDate: '2026-11-16' } },
      'ಶುಲ್ಕದ ಕೊನೆಯ ದಿನ ಹತ್ತಿರವಿದೆ',
      'Meera ಅವರ ಶುಲ್ಕ ಪಾವತಿಗೆ 16 ನವೆಂಬರ್ 2026 ಕೊನೆಯ ದಿನ.',
    ],
    [
      { key: 'fees.due_today', params: meera },
      'ಇಂದು ಶುಲ್ಕದ ಕೊನೆಯ ದಿನ',
      'Meera ಅವರ ಶುಲ್ಕ ಪಾವತಿಗೆ ಇಂದು ಕೊನೆಯ ದಿನ.',
    ],
    [
      { key: 'fees.overdue', params: { ...meera, dueDate: '2026-11-16' } },
      'ಶುಲ್ಕದ ಅವಧಿ ಮೀರಿದೆ',
      'Meera ಅವರ ಶುಲ್ಕಕ್ಕೆ 16 ನವೆಂಬರ್ 2026 ಕೊನೆಯ ದಿನವಾಗಿತ್ತು, ಇನ್ನೂ ಪಾವತಿಯಾಗಿಲ್ಲ.',
    ],
    [
      { key: 'fees.payment_recorded', params: meera },
      'ಪಾವತಿ ಸ್ವೀಕರಿಸಲಾಗಿದೆ',
      'Meera ಅವರ ಪಾವತಿ ದಾಖಲಾಗಿದೆ. ರಸೀದಿ "ಶುಲ್ಕ" ವಿಭಾಗದಲ್ಲಿ ಸಿದ್ಧವಿದೆ.',
    ],
    [
      { key: 'fees.overdue_list', params: { students: 1 } },
      'ಅವಧಿ ಮೀರಿದ ಶುಲ್ಕ',
      '1 ವಿದ್ಯಾರ್ಥಿಯ ಶುಲ್ಕದ ಅವಧಿ ಮೀರಿದೆ.',
    ],
    [
      { key: 'fees.overdue_list', params: { students: 3 } },
      'ಅವಧಿ ಮೀರಿದ ಶುಲ್ಕ',
      '3 ವಿದ್ಯಾರ್ಥಿಗಳ ಶುಲ್ಕದ ಅವಧಿ ಮೀರಿದೆ.',
    ],
    [{ key: 'events.notice', params: holiday }, 'ರಜೆ: Deepavali', '8 ನವೆಂಬರ್ 2026'],
    [
      {
        key: 'events.notice',
        params: { ...holiday, isHoliday: false, title: 'Sports Day', venue: 'Hall' },
      },
      'ಹೊಸ ಕಾರ್ಯಕ್ರಮ: Sports Day',
      '8 ನವೆಂಬರ್ 2026, ಸ್ಥಳ: Hall',
    ],
    [
      { key: 'events.notice', params: { ...holiday, change: 'updated', endDate: '2026-11-10' } },
      'ಬದಲಾವಣೆ: Deepavali',
      '8 ನವೆಂಬರ್ 2026 ರಿಂದ 10 ನವೆಂಬರ್ 2026 ವರೆಗೆ',
    ],
    [
      { key: 'events.notice', params: { ...holiday, change: 'cancelled' } },
      'ರಜೆ ರದ್ದು: Deepavali',
      'ನಿಮ್ಮ ಮಗುವಿಗೆ 8 ನವೆಂಬರ್ 2026 ರ ರಜೆ ರದ್ದಾಗಿದೆ.',
    ],
    [
      { key: 'events.notice', params: { ...holiday, change: 'cancelled', endDate: '2026-11-10' } },
      'ರಜೆ ರದ್ದು: Deepavali',
      'ನಿಮ್ಮ ಮಗುವಿಗೆ 8 ನವೆಂಬರ್ 2026 ರಿಂದ 10 ನವೆಂಬರ್ 2026 ವರೆಗಿನ ರಜೆ ರದ್ದಾಗಿದೆ.',
    ],
    [
      {
        key: 'exams.datesheet_published',
        params: { examName: 'Term 1', startDate: '2026-11-16', endDate: '2026-11-20' },
      },
      'ಪರೀಕ್ಷಾ ವೇಳಾಪಟ್ಟಿ ಪ್ರಕಟವಾಗಿದೆ',
      'Term 1: 16 ನವೆಂಬರ್ 2026 ರಿಂದ 20 ನವೆಂಬರ್ 2026 ವರೆಗೆ.',
    ],
    [
      { key: 'exams.datesheet_paper', params: { ...paper, change: 'added' } },
      'ಪರೀಕ್ಷಾ ವೇಳಾಪಟ್ಟಿ ಬದಲಾಗಿದೆ',
      'Term 1: Maths ಪತ್ರಿಕೆಯನ್ನು ಸೇರಿಸಲಾಗಿದೆ.',
    ],
    [
      { key: 'exams.datesheet_paper', params: { ...paper, change: 'changed' } },
      'ಪರೀಕ್ಷಾ ವೇಳಾಪಟ್ಟಿ ಬದಲಾಗಿದೆ',
      'Term 1: Maths ಪತ್ರಿಕೆಯನ್ನು ಬದಲಿಸಲಾಗಿದೆ.',
    ],
    [
      { key: 'exams.datesheet_paper', params: { ...paper, change: 'removed' } },
      'ಪರೀಕ್ಷಾ ವೇಳಾಪಟ್ಟಿ ಬದಲಾಗಿದೆ',
      'Term 1: Maths ಪತ್ರಿಕೆಯನ್ನು ತೆಗೆಯಲಾಗಿದೆ.',
    ],
    [
      { key: 'exams.result_published', params: { examName: 'Term 1' } },
      'ಪರೀಕ್ಷಾ ಫಲಿತಾಂಶ ಪ್ರಕಟವಾಗಿದೆ',
      'Term 1: ಫಲಿತಾಂಶ ಬಂದಿದೆ.',
    ],
    [
      { key: 'exams.marks_sheet', params: { ...sheet, event: 'submitted' } },
      'ಅಂಕಗಳು ಸಲ್ಲಿಕೆಯಾಗಿವೆ',
      'Term 1: 5 A ವಿಭಾಗದ Maths ಅಂಕಗಳನ್ನು ಪರಿಶೀಲನೆಗೆ ಸಲ್ಲಿಸಲಾಗಿದೆ.',
    ],
    [
      { key: 'exams.marks_sheet', params: { ...sheet, event: 'changed' } },
      'ಅಂಕಗಳು ಬದಲಾಗಿವೆ',
      'Term 1: 5 A ವಿಭಾಗದ Maths ಅಂಕಗಳನ್ನು ಸಲ್ಲಿಸಿದ ನಂತರ ಬದಲಿಸಲಾಗಿದೆ.',
    ],
    [
      { key: 'billing.due_raised', params: { institutionName } },
      'ಹೊಸ ಪ್ಲಾಟ್‌ಫಾರ್ಮ್ ಬಾಕಿ',
      'Sunrise School ಗೆ ಪ್ಲಾಟ್‌ಫಾರ್ಮ್ ಬಾಕಿ ವಿಧಿಸಲಾಗಿದೆ. ನೋಡಲು "ಪ್ಲಾಟ್‌ಫಾರ್ಮ್ ಬಾಕಿ" ತೆರೆಯಿರಿ.',
    ],
    [
      { key: 'ai.cap', params: { institutionName, reached: true } },
      'ಸಹಾಯಕದ ಮಿತಿ ಮುಗಿದಿದೆ',
      'ಮುಂದಿನ ತಿಂಗಳವರೆಗೆ Sunrise School ನ ಪೋಷಕರು ಸಹಾಯಕಕ್ಕೆ ಹೆಚ್ಚಿನ ಪ್ರಶ್ನೆ ಕೇಳಲಾಗದು. ಮಿತಿ ಹೆಚ್ಚಿಸಬೇಕಿದ್ದರೆ BravyNix ಅನ್ನು ಕೇಳಿ.',
    ],
    [
      { key: 'ai.cap', params: { institutionName, reached: false } },
      'ಸಹಾಯಕದ ಬಳಕೆ ಮಿತಿಯ 80% ತಲುಪಿದೆ',
      'Sunrise School ನಲ್ಲಿ ಸಹಾಯಕಕ್ಕೆ ಕೇಳಿದ ಪ್ರಶ್ನೆಗಳು ಈ ತಿಂಗಳ ಮಿತಿಯ 80% ತಲುಪಿವೆ.',
    ],
    [
      { key: 'ai.report', params: { institutionName, reason: 1 } },
      'ಸಹಾಯಕದ ಉತ್ತರದ ಬಗ್ಗೆ ವರದಿ',
      reported('ತಪ್ಪು ಉತ್ತರ'),
    ],
    [
      { key: 'ai.report', params: { institutionName, reason: 2 } },
      'ಸಹಾಯಕದ ಉತ್ತರದ ಬಗ್ಗೆ ವರದಿ',
      reported('ಅನುಮಾನಾಸ್ಪದ ಅಥವಾ ಅಸುರಕ್ಷಿತ'),
    ],
    [
      { key: 'ai.report', params: { institutionName, reason: 3 } },
      'ಸಹಾಯಕದ ಉತ್ತರದ ಬಗ್ಗೆ ವರದಿ',
      reported('ಇತರೆ'),
    ],
    [
      { key: 'admissions.follow_up', params: meera },
      'ಇಂದು ಪ್ರವೇಶದ ಅನುಸರಣೆ',
      'Meera ಅವರ ಪ್ರವೇಶ ವಿಚಾರಣೆಯನ್ನು ಅನುಸರಿಸಿ.',
    ],
    [
      { key: 'people.admin_access', params: { institutionName, granted: true } },
      'ಅಡ್ಮಿನ್ ಪ್ರವೇಶ ನೀಡಲಾಗಿದೆ',
      'ನೀವು ಈಗ Sunrise School ನ ಅಡ್ಮಿನ್.',
    ],
    [
      { key: 'people.admin_access', params: { institutionName, granted: false } },
      'ಅಡ್ಮಿನ್ ಪ್ರವೇಶ ತೆಗೆಯಲಾಗಿದೆ',
      'ನೀವು ಇನ್ನು Sunrise School ನ ಅಡ್ಮಿನ್ ಅಲ್ಲ.',
    ],
    [
      { key: 'people.admin_access', params: { institutionName: '', granted: true } },
      'ಅಡ್ಮಿನ್ ಪ್ರವೇಶ ನೀಡಲಾಗಿದೆ',
      'ನೀವು ಈಗ ಶಾಲೆಯ ಅಡ್ಮಿನ್.',
    ],
    [
      { key: 'people.admin_access', params: { institutionName: '', granted: false } },
      'ಅಡ್ಮಿನ್ ಪ್ರವೇಶ ತೆಗೆಯಲಾಗಿದೆ',
      'ನೀವು ಇನ್ನು ಶಾಲೆಯ ಅಡ್ಮಿನ್ ಅಲ್ಲ.',
    ],
  ];

  it('has every alert', () => {
    expect(new Set(alerts.map(([{ key }]) => key))).toEqual(new Set(Object.keys(ENGLISH_NOTICES)));
  });

  it.each(alerts)('writes %o', (template, title, body) => {
    expect(textIn({ title: '', body: '', template }, 'kn')).toEqual({ title, body });
  });
});
