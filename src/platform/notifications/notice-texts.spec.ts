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
    delete NOTICE_CATALOGUES.ta;
  });

  it('writes a language from its own texts', () => {
    NOTICE_CATALOGUES.ta = {
      ...ENGLISH_NOTICES,
      'fees.overdue_list': ({ students }) => ({ title: 'ta', body: `hi ${students.toString()}` }),
    };
    expect(writtenIn('ta')).toBe('ta');
    expect(textIn(stored, 'ta')).toEqual({ title: 'ta', body: 'hi 2' });
  });

  it('keeps the English text for a language that has none yet', () => {
    const unwritten = SUPPORTED_LANGUAGES.filter((language) => !(language in NOTICE_CATALOGUES));
    for (const language of [...unwritten, 'en', 'fr', 'constructor']) {
      expect(writtenIn(language)).toBe('en');
      expect(textIn(stored, language)).toEqual(english);
    }
  });

  it('keeps the carried text of a notice with no template, or one this version does not know', () => {
    NOTICE_CATALOGUES.ta = ENGLISH_NOTICES;
    const typed = { title: 'Sports day', body: 'Come at nine.' };
    expect(textIn(typed, 'ta')).toEqual(typed);
    expect(textIn({ ...typed, template: null }, 'ta')).toEqual(typed);
    const unknown = { key: 'fees.refunded', params: {} } as unknown as NoticeTemplate;
    expect(textIn({ ...typed, template: unknown }, 'ta')).toEqual(typed);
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

const reportedKannada = (reason: string) =>
  `Sunrise School ನಲ್ಲಿ ಒಬ್ಬ ಪೋಷಕರು ಸಹಾಯಕದ ಉತ್ತರದ ಬಗ್ಗೆ ವರದಿ ಮಾಡಿದ್ದಾರೆ (${reason}). ನೋಡಲು "AI ವರದಿಗಳು" ತೆರೆಯಿರಿ.`;
const reportedHindi = (reason: string) =>
  `Sunrise School में माता-पिता में से किसी ने सहायक के जवाब की रिपोर्ट की है (${reason})। देखने के लिए "AI रिपोर्ट" खोलें।`;

const reportedTelugu = (reason: string) =>
  `Sunrise Schoolలో తల్లిదండ్రులలో ఒకరు సహాయకుడి సమాధానంపై ఫిర్యాదు చేశారు (${reason}). చూడటానికి "AI ఫిర్యాదులు" తెరవండి.`;

// Each alert whole, so one that says the opposite (added for removed, given for taken away) cannot pass.
describe('the translated alerts', () => {
  const meera = { studentName: 'Meera' };
  const paper = { examName: 'Term 1', subjectName: 'Maths' };
  const sheet = { ...paper, sectionLabel: '5 A' };
  const institutionName = 'Sunrise School';

  type Written = [title: string, body: string];
  type Alert = [NoticeTemplate, { kn: Written; hi: Written; te: Written }];
  const alerts: Alert[] = [
    [
      { key: 'attendance.absent', params: { firstName: 'Meera', date: '2026-11-16' } },
      {
        kn: [
          'ಗೈರು ಎಂದು ಗುರುತಿಸಲಾಗಿದೆ',
          '16 ನವೆಂಬರ್ 2026 ರಂದು Meera ಅವರನ್ನು ಗೈರು ಎಂದು ಗುರುತಿಸಲಾಗಿದೆ.',
        ],
        hi: ['अनुपस्थिति दर्ज', 'Meera को 16 नवंबर 2026 के लिए अनुपस्थित दर्ज किया गया है।'],
        te: ['గైర్హాజరు నమోదైంది', '16 నవంబర్ 2026న Meera గైర్హాజరైనట్లు నమోదైంది.'],
      },
    ],
    [
      { key: 'diary.entry', params: { subjectName: 'Maths', date: '2026-01-02' } },
      {
        kn: ['ಹೊಸ ಡೈರಿ ನಮೂದು', 'Maths: 2 ಜನವರಿ 2026 ರ ಡೈರಿ ನಮೂದು.'],
        hi: ['नई डायरी प्रविष्टि', 'Maths: 2 जनवरी 2026 की डायरी प्रविष्टि।'],
        te: ['కొత్త డైరీ నమోదు', 'Maths: 2 జనవరి 2026 డైరీ నమోదు.'],
      },
    ],
    [
      { key: 'fees.due_soon', params: { ...meera, dueDate: '2026-11-16' } },
      {
        kn: ['ಶುಲ್ಕದ ಕೊನೆಯ ದಿನ ಹತ್ತಿರವಿದೆ', 'Meera ಅವರ ಶುಲ್ಕ ಪಾವತಿಗೆ 16 ನವೆಂಬರ್ 2026 ಕೊನೆಯ ದಿನ.'],
        hi: [
          'फ़ीस की आख़िरी तारीख़ पास है',
          'Meera की फ़ीस भरने की आख़िरी तारीख़ 16 नवंबर 2026 है।',
        ],
        te: ['ఫీజు గడువు దగ్గరపడింది', 'Meera ఫీజు చెల్లించడానికి చివరి తేదీ 16 నవంబర్ 2026.'],
      },
    ],
    [
      { key: 'fees.due_today', params: meera },
      {
        kn: ['ಇಂದು ಶುಲ್ಕದ ಕೊನೆಯ ದಿನ', 'Meera ಅವರ ಶುಲ್ಕ ಪಾವತಿಗೆ ಇಂದು ಕೊನೆಯ ದಿನ.'],
        hi: ['आज फ़ीस की आख़िरी तारीख़ है', 'Meera की फ़ीस भरने की आज आख़िरी तारीख़ है।'],
        te: ['ఈ రోజే ఫీజు చివరి తేదీ', 'Meera ఫీజు చెల్లించడానికి ఈ రోజే చివరి తేదీ.'],
      },
    ],
    [
      { key: 'fees.overdue', params: { ...meera, dueDate: '2026-11-16' } },
      {
        kn: [
          'ಶುಲ್ಕದ ಅವಧಿ ಮೀರಿದೆ',
          'Meera ಅವರ ಶುಲ್ಕಕ್ಕೆ 16 ನವೆಂಬರ್ 2026 ಕೊನೆಯ ದಿನವಾಗಿತ್ತು, ಇನ್ನೂ ಪಾವತಿಯಾಗಿಲ್ಲ.',
        ],
        hi: [
          'फ़ीस की तारीख़ निकल गई है',
          'Meera की फ़ीस की आख़िरी तारीख़ 16 नवंबर 2026 थी, भुगतान अभी बाकी है।',
        ],
        te: ['ఫీజు గడువు దాటింది', 'Meera ఫీజు చివరి తేదీ 16 నవంబర్ 2026, ఇంకా చెల్లించలేదు.'],
      },
    ],
    [
      { key: 'fees.payment_recorded', params: meera },
      {
        kn: [
          'ಪಾವತಿ ಸ್ವೀಕರಿಸಲಾಗಿದೆ',
          'Meera ಅವರ ಪಾವತಿ ದಾಖಲಾಗಿದೆ. ರಸೀದಿ "ಶುಲ್ಕ" ವಿಭಾಗದಲ್ಲಿ ಸಿದ್ಧವಿದೆ.',
        ],
        hi: ['भुगतान मिल गया', 'Meera की फ़ीस का भुगतान दर्ज हो गया है। रसीद "फ़ीस" में तैयार है।'],
        te: ['చెల్లింపు అందింది', 'Meera ఫీజు చెల్లింపు నమోదైంది. రసీదు "ఫీజులు"లో సిద్ధంగా ఉంది.'],
      },
    ],
    [
      { key: 'fees.overdue_list', params: { students: 1 } },
      {
        kn: ['ಅವಧಿ ಮೀರಿದ ಶುಲ್ಕ', '1 ವಿದ್ಯಾರ್ಥಿಯ ಶುಲ್ಕದ ಅವಧಿ ಮೀರಿದೆ.'],
        hi: ['तारीख़ निकल चुकी फ़ीस', '1 विद्यार्थी की फ़ीस की तारीख़ निकल चुकी है।'],
        te: ['గడువు దాటిన ఫీజులు', '1 విద్యార్థి ఫీజు గడువు దాటింది.'],
      },
    ],
    [
      { key: 'fees.overdue_list', params: { students: 3 } },
      {
        kn: ['ಅವಧಿ ಮೀರಿದ ಶುಲ್ಕ', '3 ವಿದ್ಯಾರ್ಥಿಗಳ ಶುಲ್ಕದ ಅವಧಿ ಮೀರಿದೆ.'],
        hi: ['तारीख़ निकल चुकी फ़ीस', '3 विद्यार्थियों की फ़ीस की तारीख़ निकल चुकी है।'],
        te: ['గడువు దాటిన ఫీజులు', '3 మంది విద్యార్థుల ఫీజు గడువు దాటింది.'],
      },
    ],
    [
      { key: 'events.notice', params: holiday },
      {
        kn: ['ರಜೆ: Deepavali', '8 ನವೆಂಬರ್ 2026'],
        hi: ['अवकाश: Deepavali', '8 नवंबर 2026'],
        te: ['సెలవు: Deepavali', '8 నవంబర్ 2026'],
      },
    ],
    [
      {
        key: 'events.notice',
        params: { ...holiday, isHoliday: false, title: 'Sports Day', venue: 'Hall' },
      },
      {
        kn: ['ಹೊಸ ಕಾರ್ಯಕ್ರಮ: Sports Day', '8 ನವೆಂಬರ್ 2026, ಸ್ಥಳ: Hall'],
        hi: ['नया कार्यक्रम: Sports Day', '8 नवंबर 2026, स्थान: Hall'],
        te: ['కొత్త కార్యక్రమం: Sports Day', '8 నవంబర్ 2026, వేదిక: Hall'],
      },
    ],
    [
      { key: 'events.notice', params: { ...holiday, change: 'updated', endDate: '2026-11-10' } },
      {
        kn: ['ಬದಲಾವಣೆ: Deepavali', '8 ನವೆಂಬರ್ 2026 ರಿಂದ 10 ನವೆಂಬರ್ 2026 ವರೆಗೆ'],
        hi: ['बदलाव: Deepavali', '8 नवंबर 2026 से 10 नवंबर 2026 तक'],
        te: ['మార్పు: Deepavali', '8 నవంబర్ 2026 నుండి 10 నవంబర్ 2026 వరకు'],
      },
    ],
    [
      { key: 'events.notice', params: { ...holiday, change: 'cancelled' } },
      {
        kn: ['ರಜೆ ರದ್ದು: Deepavali', 'ನಿಮ್ಮ ಮಗುವಿಗೆ 8 ನವೆಂಬರ್ 2026 ರ ರಜೆ ರದ್ದಾಗಿದೆ.'],
        hi: ['अवकाश रद्द: Deepavali', 'आपके बच्चे का 8 नवंबर 2026 का अवकाश रद्द कर दिया गया है।'],
        te: ['సెలవు రద్దు: Deepavali', 'మీ బిడ్డకు 8 నవంబర్ 2026న ఉన్న సెలవు రద్దయింది.'],
      },
    ],
    [
      { key: 'events.notice', params: { ...holiday, change: 'cancelled', endDate: '2026-11-10' } },
      {
        kn: [
          'ರಜೆ ರದ್ದು: Deepavali',
          'ನಿಮ್ಮ ಮಗುವಿಗೆ 8 ನವೆಂಬರ್ 2026 ರಿಂದ 10 ನವೆಂಬರ್ 2026 ವರೆಗಿನ ರಜೆ ರದ್ದಾಗಿದೆ.',
        ],
        hi: [
          'अवकाश रद्द: Deepavali',
          'आपके बच्चे का 8 नवंबर 2026 से 10 नवंबर 2026 तक का अवकाश रद्द कर दिया गया है।',
        ],
        te: [
          'సెలవు రద్దు: Deepavali',
          'మీ బిడ్డకు 8 నవంబర్ 2026 నుండి 10 నవంబర్ 2026 వరకు ఉన్న సెలవు రద్దయింది.',
        ],
      },
    ],
    [
      {
        key: 'exams.datesheet_published',
        params: { examName: 'Term 1', startDate: '2026-11-16', endDate: '2026-11-20' },
      },
      {
        kn: [
          'ಪರೀಕ್ಷಾ ವೇಳಾಪಟ್ಟಿ ಪ್ರಕಟವಾಗಿದೆ',
          'Term 1: 16 ನವೆಂಬರ್ 2026 ರಿಂದ 20 ನವೆಂಬರ್ 2026 ವರೆಗೆ.',
        ],
        hi: ['डेटशीट प्रकाशित हो गई है', 'Term 1: 16 नवंबर 2026 से 20 नवंबर 2026 तक की डेटशीट।'],
        te: ['డేట్‌షీట్ ప్రచురించబడింది', 'Term 1: 16 నవంబర్ 2026 నుండి 20 నవంబర్ 2026 వరకు.'],
      },
    ],
    [
      { key: 'exams.datesheet_paper', params: { ...paper, change: 'added' } },
      {
        kn: ['ಪರೀಕ್ಷಾ ವೇಳಾಪಟ್ಟಿ ಬದಲಾಗಿದೆ', 'Term 1: Maths ಪತ್ರಿಕೆಯನ್ನು ಸೇರಿಸಲಾಗಿದೆ.'],
        hi: ['डेटशीट बदल गई है', 'Term 1: Maths का पेपर जोड़ा गया है।'],
        te: ['డేట్‌షీట్ మారింది', 'Term 1: Maths పేపర్ జోడించబడింది.'],
      },
    ],
    [
      { key: 'exams.datesheet_paper', params: { ...paper, change: 'changed' } },
      {
        kn: ['ಪರೀಕ್ಷಾ ವೇಳಾಪಟ್ಟಿ ಬದಲಾಗಿದೆ', 'Term 1: Maths ಪತ್ರಿಕೆಯನ್ನು ಬದಲಿಸಲಾಗಿದೆ.'],
        hi: ['डेटशीट बदल गई है', 'Term 1: Maths का पेपर बदला गया है।'],
        te: ['డేట్‌షీట్ మారింది', 'Term 1: Maths పేపర్ మార్చబడింది.'],
      },
    ],
    [
      { key: 'exams.datesheet_paper', params: { ...paper, change: 'removed' } },
      {
        kn: ['ಪರೀಕ್ಷಾ ವೇಳಾಪಟ್ಟಿ ಬದಲಾಗಿದೆ', 'Term 1: Maths ಪತ್ರಿಕೆಯನ್ನು ತೆಗೆಯಲಾಗಿದೆ.'],
        hi: ['डेटशीट बदल गई है', 'Term 1: Maths का पेपर हटाया गया है।'],
        te: ['డేట్‌షీట్ మారింది', 'Term 1: Maths పేపర్ తీసివేయబడింది.'],
      },
    ],
    [
      { key: 'exams.result_published', params: { examName: 'Term 1' } },
      {
        kn: ['ಪರೀಕ್ಷಾ ಫಲಿತಾಂಶ ಪ್ರಕಟವಾಗಿದೆ', 'Term 1: ಫಲಿತಾಂಶ ಬಂದಿದೆ.'],
        hi: ['परीक्षा परिणाम प्रकाशित', 'Term 1: परिणाम आ गया है।'],
        te: ['పరీక్ష ఫలితం ప్రచురించబడింది', 'Term 1: ఫలితం వచ్చింది.'],
      },
    ],
    [
      { key: 'exams.marks_sheet', params: { ...sheet, event: 'submitted' } },
      {
        kn: ['ಅಂಕಗಳು ಸಲ್ಲಿಕೆಯಾಗಿವೆ', 'Term 1: 5 A ವಿಭಾಗದ Maths ಅಂಕಗಳನ್ನು ಪರಿಶೀಲನೆಗೆ ಸಲ್ಲಿಸಲಾಗಿದೆ.'],
        hi: ['अंक जमा हुए', 'Term 1: सेक्शन 5 A के Maths के अंक जाँच के लिए जमा किए गए हैं।'],
        te: [
          'మార్కులు సమర్పించబడ్డాయి',
          'Term 1: సెక్షన్ 5 A Maths మార్కులు పరిశీలన కోసం సమర్పించబడ్డాయి.',
        ],
      },
    ],
    [
      { key: 'exams.marks_sheet', params: { ...sheet, event: 'changed' } },
      {
        kn: ['ಅಂಕಗಳು ಬದಲಾಗಿವೆ', 'Term 1: 5 A ವಿಭಾಗದ Maths ಅಂಕಗಳನ್ನು ಸಲ್ಲಿಸಿದ ನಂತರ ಬದಲಿಸಲಾಗಿದೆ.'],
        hi: ['अंक बदले गए', 'Term 1: सेक्शन 5 A के Maths के अंक जमा होने के बाद बदले गए हैं।'],
        te: [
          'మార్కులు మార్చబడ్డాయి',
          'Term 1: సెక్షన్ 5 A Maths మార్కులు సమర్పించిన తర్వాత మార్చబడ్డాయి.',
        ],
      },
    ],
    [
      { key: 'billing.due_raised', params: { institutionName } },
      {
        kn: [
          'ಹೊಸ ಪ್ಲಾಟ್‌ಫಾರ್ಮ್ ಬಾಕಿ',
          'Sunrise School ಗೆ ಪ್ಲಾಟ್‌ಫಾರ್ಮ್ ಬಾಕಿ ವಿಧಿಸಲಾಗಿದೆ. ನೋಡಲು "ಪ್ಲಾಟ್‌ಫಾರ್ಮ್ ಬಾಕಿ" ತೆರೆಯಿರಿ.',
        ],
        hi: [
          'नया प्लेटफ़ॉर्म बकाया',
          'Sunrise School पर प्लेटफ़ॉर्म बकाया लगाया गया है। देखने के लिए "प्लेटफ़ॉर्म बकाया" खोलें।',
        ],
        te: [
          'కొత్త ప్లాట్‌ఫారమ్ బకాయి',
          'Sunrise Schoolకు ప్లాట్‌ఫారమ్ బకాయి వేశారు. చూడటానికి "ప్లాట్‌ఫారమ్ బకాయిలు" తెరవండి.',
        ],
      },
    ],
    [
      { key: 'ai.cap', params: { institutionName, reached: true } },
      {
        kn: [
          'ಸಹಾಯಕದ ಮಿತಿ ಮುಗಿದಿದೆ',
          'ಮುಂದಿನ ತಿಂಗಳವರೆಗೆ Sunrise School ನ ಪೋಷಕರು ಸಹಾಯಕಕ್ಕೆ ಹೆಚ್ಚಿನ ಪ್ರಶ್ನೆ ಕೇಳಲಾಗದು. ಮಿತಿ ಹೆಚ್ಚಿಸಬೇಕಿದ್ದರೆ BravyNix ಅನ್ನು ಕೇಳಿ.',
        ],
        hi: [
          'सहायक की सीमा पूरी हो गई',
          'अगले महीने तक Sunrise School के माता-पिता सहायक से और सवाल नहीं पूछ सकेंगे। सीमा बढ़वाने के लिए BravyNix से कहें।',
        ],
        te: [
          'సహాయకుడి పరిమితి పూర్తయింది',
          'వచ్చే నెల వరకు Sunrise Schoolలోని తల్లిదండ్రులు సహాయకుడిని ఇంకా ప్రశ్నలు అడగలేరు. పరిమితి పెంచాలంటే BravyNixను అడగండి.',
        ],
      },
    ],
    [
      { key: 'ai.cap', params: { institutionName, reached: false } },
      {
        kn: [
          'ಸಹಾಯಕದ ಬಳಕೆ ಮಿತಿಯ 80% ತಲುಪಿದೆ',
          'Sunrise School ನಲ್ಲಿ ಸಹಾಯಕಕ್ಕೆ ಕೇಳಿದ ಪ್ರಶ್ನೆಗಳು ಈ ತಿಂಗಳ ಮಿತಿಯ 80% ತಲುಪಿವೆ.',
        ],
        hi: [
          'सहायक का इस्तेमाल सीमा के 80% तक पहुँचा',
          'Sunrise School में सहायक से पूछे गए सवाल इस महीने की सीमा के 80% तक पहुँच गए हैं।',
        ],
        te: [
          'సహాయకుడి వాడకం పరిమితిలో 80%కు చేరింది',
          'Sunrise Schoolలో సహాయకుడిని అడిగిన ప్రశ్నలు ఈ నెల పరిమితిలో 80%కు చేరాయి.',
        ],
      },
    ],
    [
      { key: 'ai.report', params: { institutionName, reason: 1 } },
      {
        kn: ['ಸಹಾಯಕದ ಉತ್ತರದ ಬಗ್ಗೆ ವರದಿ', reportedKannada('ತಪ್ಪು ಉತ್ತರ')],
        hi: ['सहायक के जवाब की रिपोर्ट', reportedHindi('गलत जवाब')],
        te: ['సహాయకుడి సమాధానంపై ఫిర్యాదు', reportedTelugu('తప్పు సమాధానం')],
      },
    ],
    [
      { key: 'ai.report', params: { institutionName, reason: 2 } },
      {
        kn: ['ಸಹಾಯಕದ ಉತ್ತರದ ಬಗ್ಗೆ ವರದಿ', reportedKannada('ಅನುಮಾನಾಸ್ಪದ ಅಥವಾ ಅಸುರಕ್ಷಿತ')],
        hi: ['सहायक के जवाब की रिपोर्ट', reportedHindi('संदिग्ध या असुरक्षित')],
        te: ['సహాయకుడి సమాధానంపై ఫిర్యాదు', reportedTelugu('అనుమానాస్పదం లేదా సురక్షితం కాదు')],
      },
    ],
    [
      { key: 'ai.report', params: { institutionName, reason: 3 } },
      {
        kn: ['ಸಹಾಯಕದ ಉತ್ತರದ ಬಗ್ಗೆ ವರದಿ', reportedKannada('ಇತರೆ')],
        hi: ['सहायक के जवाब की रिपोर्ट', reportedHindi('अन्य')],
        te: ['సహాయకుడి సమాధానంపై ఫిర్యాదు', reportedTelugu('ఇతరం')],
      },
    ],
    [
      { key: 'admissions.follow_up', params: meera },
      {
        kn: ['ಇಂದು ಪ್ರವೇಶದ ಅನುಸರಣೆ', 'Meera ಅವರ ಪ್ರವೇಶ ವಿಚಾರಣೆಯನ್ನು ಅನುಸರಿಸಿ.'],
        hi: ['आज दाख़िले का फ़ॉलो-अप', 'Meera की दाख़िला पूछताछ पर फ़ॉलो-अप करें।'],
        te: ['ఈ రోజు ప్రవేశ ఫాలో-అప్', 'Meera ప్రవేశ విచారణపై ఫాలో-అప్ చేయండి.'],
      },
    ],
    [
      { key: 'people.admin_access', params: { institutionName, granted: true } },
      {
        kn: ['ಅಡ್ಮಿನ್ ಪ್ರವೇಶ ನೀಡಲಾಗಿದೆ', 'ನೀವು ಈಗ Sunrise School ನ ಅಡ್ಮಿನ್.'],
        hi: ['एडमिन अधिकार दिया गया', 'अब आप Sunrise School के एडमिन हैं।'],
        te: ['అడ్మిన్ హక్కు ఇవ్వబడింది', 'ఇప్పుడు మీరు Sunrise School అడ్మిన్.'],
      },
    ],
    [
      { key: 'people.admin_access', params: { institutionName, granted: false } },
      {
        kn: ['ಅಡ್ಮಿನ್ ಪ್ರವೇಶ ತೆಗೆಯಲಾಗಿದೆ', 'ನೀವು ಇನ್ನು Sunrise School ನ ಅಡ್ಮಿನ್ ಅಲ್ಲ.'],
        hi: ['एडमिन अधिकार हटाया गया', 'अब आप Sunrise School के एडमिन नहीं हैं।'],
        te: ['అడ్మిన్ హక్కు తీసివేయబడింది', 'మీరు ఇకపై Sunrise School అడ్మిన్ కాదు.'],
      },
    ],
    [
      { key: 'people.admin_access', params: { institutionName: '', granted: true } },
      {
        kn: ['ಅಡ್ಮಿನ್ ಪ್ರವೇಶ ನೀಡಲಾಗಿದೆ', 'ನೀವು ಈಗ ಶಾಲೆಯ ಅಡ್ಮಿನ್.'],
        hi: ['एडमिन अधिकार दिया गया', 'अब आप स्कूल के एडमिन हैं।'],
        te: ['అడ్మిన్ హక్కు ఇవ్వబడింది', 'ఇప్పుడు మీరు పాఠశాల అడ్మిన్.'],
      },
    ],
    [
      { key: 'people.admin_access', params: { institutionName: '', granted: false } },
      {
        kn: ['ಅಡ್ಮಿನ್ ಪ್ರವೇಶ ತೆಗೆಯಲಾಗಿದೆ', 'ನೀವು ಇನ್ನು ಶಾಲೆಯ ಅಡ್ಮಿನ್ ಅಲ್ಲ.'],
        hi: ['एडमिन अधिकार हटाया गया', 'अब आप स्कूल के एडमिन नहीं हैं।'],
        te: ['అడ్మిన్ హక్కు తీసివేయబడింది', 'మీరు ఇకపై పాఠశాల అడ్మిన్ కాదు.'],
      },
    ],
  ];

  it('are every language but English', () => {
    const [, written] = alerts[0]!;
    expect(['en', ...Object.keys(written)].toSorted()).toEqual(
      Object.keys(NOTICE_CATALOGUES).toSorted(),
    );
  });

  it('have every alert', () => {
    expect(new Set(alerts.map(([{ key }]) => key))).toEqual(new Set(Object.keys(ENGLISH_NOTICES)));
  });

  it.each(alerts)('write %o', (template, written) => {
    for (const [language, [title, body]] of Object.entries(written)) {
      expect(textIn({ title: '', body: '', template }, language)).toEqual({ title, body });
      // A Hindi full stop right after a figure reads as one more digit of it.
      expect(body).not.toMatch(/\d।/);
    }
  });
});
