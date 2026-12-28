import { formatDay } from '../../common/time/format-day.js';
import type { NoticeCatalogue } from './notice-templates.js';

const MONTHS = [
  'जनवरी',
  'फ़रवरी',
  'मार्च',
  'अप्रैल',
  'मई',
  'जून',
  'जुलाई',
  'अगस्त',
  'सितंबर',
  'अक्टूबर',
  'नवंबर',
  'दिसंबर',
];

const day = (date: string): string => formatDay(date, MONTHS);

/** "X से Y तक", both ends of a stretch of days. */
const stretch = (start: string, end: string): string => `${day(start)} से ${day(end)} तक`;

/** The one day, or the stretch from the first to the last. */
const days = (start: string, end: string): string =>
  start === end ? day(start) : stretch(start, end);

function reportReason(reason: number): string {
  switch (reason) {
    case 1:
      return 'गलत जवाब';
    case 2:
      return 'संदिग्ध या असुरक्षित';
    default:
      return 'अन्य';
  }
}

const PAPER_CHANGE = { added: 'जोड़ा गया है', changed: 'बदला गया है', removed: 'हटाया गया है' };

export const HINDI_NOTICES: NoticeCatalogue = {
  'attendance.absent': ({ firstName, date }) => ({
    title: 'अनुपस्थिति दर्ज',
    body: `${firstName} को ${day(date)} के लिए अनुपस्थित दर्ज किया गया है।`,
  }),
  'diary.entry': ({ subjectName, date }) => ({
    title: 'नई डायरी प्रविष्टि',
    body: `${subjectName}: ${day(date)} की डायरी प्रविष्टि।`,
  }),
  'fees.due_soon': ({ studentName, dueDate }) => ({
    title: 'फ़ीस की आख़िरी तारीख़ पास है',
    body: `${studentName} की फ़ीस भरने की आख़िरी तारीख़ ${day(dueDate)} है।`,
  }),
  'fees.due_today': ({ studentName }) => ({
    title: 'आज फ़ीस की आख़िरी तारीख़ है',
    body: `${studentName} की फ़ीस भरने की आज आख़िरी तारीख़ है।`,
  }),
  'fees.overdue': ({ studentName, dueDate }) => ({
    title: 'फ़ीस की तारीख़ निकल गई है',
    body: `${studentName} की फ़ीस की आख़िरी तारीख़ ${day(dueDate)} थी, भुगतान अभी बाकी है।`,
  }),
  'fees.payment_recorded': ({ studentName }) => ({
    title: 'भुगतान मिल गया',
    body: `${studentName} की फ़ीस का भुगतान दर्ज हो गया है। रसीद "फ़ीस" में तैयार है।`,
  }),
  'fees.overdue_list': ({ students }) => ({
    title: 'तारीख़ निकल चुकी फ़ीस',
    body: `${students.toString()} ${students === 1 ? 'विद्यार्थी' : 'विद्यार्थियों'} की फ़ीस की तारीख़ निकल चुकी है।`,
  }),
  'events.notice': ({ change, isHoliday, title, startDate, endDate, venue }) => {
    const created = isHoliday ? 'अवकाश' : 'नया कार्यक्रम';
    const lead = { created, updated: 'बदलाव', cancelled: 'अवकाश रद्द' }[change];
    const when = days(startDate, endDate);
    return {
      title: `${lead}: ${title}`,
      body:
        change === 'cancelled'
          ? `आपके बच्चे का ${when} का अवकाश रद्द कर दिया गया है।`
          : venue === null
            ? when
            : `${when}, स्थान: ${venue}`,
    };
  },
  'exams.datesheet_published': ({ examName, startDate, endDate }) => ({
    title: 'डेटशीट प्रकाशित हो गई है',
    body: `${examName}: ${days(startDate, endDate)} की डेटशीट।`,
  }),
  'exams.datesheet_paper': ({ examName, subjectName, change }) => ({
    title: 'डेटशीट बदल गई है',
    body: `${examName}: ${subjectName} का पेपर ${PAPER_CHANGE[change]}।`,
  }),
  'exams.result_published': ({ examName }) => ({
    title: 'परीक्षा परिणाम प्रकाशित',
    body: `${examName}: परिणाम आ गया है।`,
  }),
  'exams.marks_sheet': ({ event, examName, subjectName, sectionLabel }) => ({
    title: event === 'submitted' ? 'अंक जमा हुए' : 'अंक बदले गए',
    body: `${examName}: सेक्शन ${sectionLabel} के ${subjectName} के अंक ${
      event === 'submitted' ? 'जाँच के लिए जमा किए गए हैं' : 'जमा होने के बाद बदले गए हैं'
    }।`,
  }),
  'billing.due_raised': ({ institutionName }) => ({
    title: 'नया प्लेटफ़ॉर्म बकाया',
    body: `${institutionName} पर प्लेटफ़ॉर्म बकाया लगाया गया है। देखने के लिए "प्लेटफ़ॉर्म बकाया" खोलें।`,
  }),
  'ai.cap': ({ institutionName, reached }) =>
    reached
      ? {
          title: 'सहायक की सीमा पूरी हो गई',
          body: `अगले महीने तक ${institutionName} के माता-पिता सहायक से और सवाल नहीं पूछ सकेंगे। सीमा बढ़वाने के लिए BravyNix से कहें।`,
        }
      : {
          title: 'सहायक का इस्तेमाल सीमा के 80% तक पहुँचा',
          body: `${institutionName} में सहायक से पूछे गए सवाल इस महीने की सीमा के 80% तक पहुँच गए हैं।`,
        },
  'ai.report': ({ institutionName, reason }) => ({
    title: 'सहायक के जवाब की रिपोर्ट',
    body: `${institutionName} में माता-पिता में से किसी ने सहायक के जवाब की रिपोर्ट की है (${reportReason(reason)})। देखने के लिए "AI रिपोर्ट" खोलें।`,
  }),
  'admissions.follow_up': ({ studentName }) => ({
    title: 'आज दाख़िले का फ़ॉलो-अप',
    body: `${studentName} की दाख़िला पूछताछ पर फ़ॉलो-अप करें।`,
  }),
  'people.admin_access': ({ granted, institutionName }) => {
    const ofSchool = institutionName ? `${institutionName} के` : 'स्कूल के';
    return granted
      ? { title: 'एडमिन अधिकार दिया गया', body: `अब आप ${ofSchool} एडमिन हैं।` }
      : { title: 'एडमिन अधिकार हटाया गया', body: `अब आप ${ofSchool} एडमिन नहीं हैं।` };
  },
};
