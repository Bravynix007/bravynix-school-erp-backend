import { formatDay } from '../../common/time/format-day.js';
import type { NoticeCatalogue } from './notice-templates.js';

const MONTHS = [
  'ಜನವರಿ',
  'ಫೆಬ್ರವರಿ',
  'ಮಾರ್ಚ್',
  'ಏಪ್ರಿಲ್',
  'ಮೇ',
  'ಜೂನ್',
  'ಜುಲೈ',
  'ಆಗಸ್ಟ್',
  'ಸೆಪ್ಟೆಂಬರ್',
  'ಅಕ್ಟೋಬರ್',
  'ನವೆಂಬರ್',
  'ಡಿಸೆಂಬರ್',
];

const day = (date: string): string => formatDay(date, MONTHS);

/** "X ರಿಂದ Y", to be closed with "ವರೆಗೆ" or "ವರೆಗಿನ" as its sentence needs. */
const stretch = (start: string, end: string): string => `${day(start)} ರಿಂದ ${day(end)}`;

/** The one day, or the stretch from the first to the last. */
const days = (start: string, end: string): string =>
  start === end ? day(start) : `${stretch(start, end)} ವರೆಗೆ`;

function reportReason(reason: number): string {
  switch (reason) {
    case 1:
      return 'ತಪ್ಪು ಉತ್ತರ';
    case 2:
      return 'ಅನುಮಾನಾಸ್ಪದ ಅಥವಾ ಅಸುರಕ್ಷಿತ';
    default:
      return 'ಇತರೆ';
  }
}

const PAPER_CHANGE = { added: 'ಸೇರಿಸಲಾಗಿದೆ', changed: 'ಬದಲಿಸಲಾಗಿದೆ', removed: 'ತೆಗೆಯಲಾಗಿದೆ' };

export const KANNADA_NOTICES: NoticeCatalogue = {
  'attendance.absent': ({ firstName, date }) => ({
    title: 'ಗೈರು ಎಂದು ಗುರುತಿಸಲಾಗಿದೆ',
    body: `${day(date)} ರಂದು ${firstName} ಅವರನ್ನು ಗೈರು ಎಂದು ಗುರುತಿಸಲಾಗಿದೆ.`,
  }),
  'diary.entry': ({ subjectName, date }) => ({
    title: 'ಹೊಸ ಡೈರಿ ನಮೂದು',
    body: `${subjectName}: ${day(date)} ರ ಡೈರಿ ನಮೂದು.`,
  }),
  'fees.due_soon': ({ studentName, dueDate }) => ({
    title: 'ಶುಲ್ಕದ ಕೊನೆಯ ದಿನ ಹತ್ತಿರವಿದೆ',
    body: `${studentName} ಅವರ ಶುಲ್ಕ ಪಾವತಿಗೆ ${day(dueDate)} ಕೊನೆಯ ದಿನ.`,
  }),
  'fees.due_today': ({ studentName }) => ({
    title: 'ಇಂದು ಶುಲ್ಕದ ಕೊನೆಯ ದಿನ',
    body: `${studentName} ಅವರ ಶುಲ್ಕ ಪಾವತಿಗೆ ಇಂದು ಕೊನೆಯ ದಿನ.`,
  }),
  'fees.overdue': ({ studentName, dueDate }) => ({
    title: 'ಶುಲ್ಕದ ಅವಧಿ ಮೀರಿದೆ',
    body: `${studentName} ಅವರ ಶುಲ್ಕಕ್ಕೆ ${day(dueDate)} ಕೊನೆಯ ದಿನವಾಗಿತ್ತು, ಇನ್ನೂ ಪಾವತಿಯಾಗಿಲ್ಲ.`,
  }),
  'fees.payment_recorded': ({ studentName }) => ({
    title: 'ಪಾವತಿ ಸ್ವೀಕರಿಸಲಾಗಿದೆ',
    body: `${studentName} ಅವರ ಪಾವತಿ ದಾಖಲಾಗಿದೆ. ರಸೀದಿ "ಶುಲ್ಕ" ವಿಭಾಗದಲ್ಲಿ ಸಿದ್ಧವಿದೆ.`,
  }),
  'fees.overdue_list': ({ students }) => ({
    title: 'ಅವಧಿ ಮೀರಿದ ಶುಲ್ಕ',
    body: `${students.toString()} ${students === 1 ? 'ವಿದ್ಯಾರ್ಥಿಯ' : 'ವಿದ್ಯಾರ್ಥಿಗಳ'} ಶುಲ್ಕದ ಅವಧಿ ಮೀರಿದೆ.`,
  }),
  'events.notice': ({ change, isHoliday, title, startDate, endDate, venue }) => {
    const created = isHoliday ? 'ರಜೆ' : 'ಹೊಸ ಕಾರ್ಯಕ್ರಮ';
    const lead = { created, updated: 'ಬದಲಾವಣೆ', cancelled: 'ರಜೆ ರದ್ದು' }[change];
    const when = days(startDate, endDate);
    const holiday =
      startDate === endDate ? `${when} ರ ರಜೆ` : `${stretch(startDate, endDate)} ವರೆಗಿನ ರಜೆ`;
    return {
      title: `${lead}: ${title}`,
      body:
        change === 'cancelled'
          ? `ನಿಮ್ಮ ಮಗುವಿಗೆ ${holiday} ರದ್ದಾಗಿದೆ.`
          : venue === null
            ? when
            : `${when}, ಸ್ಥಳ: ${venue}`,
    };
  },
  'exams.datesheet_published': ({ examName, startDate, endDate }) => ({
    title: 'ಪರೀಕ್ಷಾ ವೇಳಾಪಟ್ಟಿ ಪ್ರಕಟವಾಗಿದೆ',
    body: `${examName}: ${days(startDate, endDate)}.`,
  }),
  'exams.datesheet_paper': ({ examName, subjectName, change }) => ({
    title: 'ಪರೀಕ್ಷಾ ವೇಳಾಪಟ್ಟಿ ಬದಲಾಗಿದೆ',
    body: `${examName}: ${subjectName} ಪತ್ರಿಕೆಯನ್ನು ${PAPER_CHANGE[change]}.`,
  }),
  'exams.result_published': ({ examName }) => ({
    title: 'ಪರೀಕ್ಷಾ ಫಲಿತಾಂಶ ಪ್ರಕಟವಾಗಿದೆ',
    body: `${examName}: ಫಲಿತಾಂಶ ಬಂದಿದೆ.`,
  }),
  'exams.marks_sheet': ({ event, examName, subjectName, sectionLabel }) => ({
    title: event === 'submitted' ? 'ಅಂಕಗಳು ಸಲ್ಲಿಕೆಯಾಗಿವೆ' : 'ಅಂಕಗಳು ಬದಲಾಗಿವೆ',
    body: `${examName}: ${sectionLabel} ವಿಭಾಗದ ${subjectName} ಅಂಕಗಳನ್ನು ${
      event === 'submitted' ? 'ಪರಿಶೀಲನೆಗೆ ಸಲ್ಲಿಸಲಾಗಿದೆ' : 'ಸಲ್ಲಿಸಿದ ನಂತರ ಬದಲಿಸಲಾಗಿದೆ'
    }.`,
  }),
  'billing.due_raised': ({ institutionName }) => ({
    title: 'ಹೊಸ ಪ್ಲಾಟ್‌ಫಾರ್ಮ್ ಬಾಕಿ',
    body: `${institutionName} ಗೆ ಪ್ಲಾಟ್‌ಫಾರ್ಮ್ ಬಾಕಿ ವಿಧಿಸಲಾಗಿದೆ. ನೋಡಲು "ಪ್ಲಾಟ್‌ಫಾರ್ಮ್ ಬಾಕಿ" ತೆರೆಯಿರಿ.`,
  }),
  'ai.cap': ({ institutionName, reached }) =>
    reached
      ? {
          title: 'ಸಹಾಯಕದ ಮಿತಿ ಮುಗಿದಿದೆ',
          body: `ಮುಂದಿನ ತಿಂಗಳವರೆಗೆ ${institutionName} ನ ಪೋಷಕರು ಸಹಾಯಕಕ್ಕೆ ಹೆಚ್ಚಿನ ಪ್ರಶ್ನೆ ಕೇಳಲಾಗದು. ಮಿತಿ ಹೆಚ್ಚಿಸಬೇಕಿದ್ದರೆ BravyNix ಅನ್ನು ಕೇಳಿ.`,
        }
      : {
          title: 'ಸಹಾಯಕದ ಬಳಕೆ ಮಿತಿಯ 80% ತಲುಪಿದೆ',
          body: `${institutionName} ನಲ್ಲಿ ಸಹಾಯಕಕ್ಕೆ ಕೇಳಿದ ಪ್ರಶ್ನೆಗಳು ಈ ತಿಂಗಳ ಮಿತಿಯ 80% ತಲುಪಿವೆ.`,
        },
  'ai.report': ({ institutionName, reason }) => ({
    title: 'ಸಹಾಯಕದ ಉತ್ತರದ ಬಗ್ಗೆ ವರದಿ',
    body: `${institutionName} ನಲ್ಲಿ ಒಬ್ಬ ಪೋಷಕರು ಸಹಾಯಕದ ಉತ್ತರದ ಬಗ್ಗೆ ವರದಿ ಮಾಡಿದ್ದಾರೆ (${reportReason(reason)}). ನೋಡಲು "AI ವರದಿಗಳು" ತೆರೆಯಿರಿ.`,
  }),
  'admissions.follow_up': ({ studentName }) => ({
    title: 'ಇಂದು ಪ್ರವೇಶದ ಅನುಸರಣೆ',
    body: `${studentName} ಅವರ ಪ್ರವೇಶ ವಿಚಾರಣೆಯನ್ನು ಅನುಸರಿಸಿ.`,
  }),
  'people.admin_access': ({ granted, institutionName }) => {
    const ofSchool = institutionName ? `${institutionName} ನ` : 'ಶಾಲೆಯ';
    return granted
      ? { title: 'ಅಡ್ಮಿನ್ ಪ್ರವೇಶ ನೀಡಲಾಗಿದೆ', body: `ನೀವು ಈಗ ${ofSchool} ಅಡ್ಮಿನ್.` }
      : { title: 'ಅಡ್ಮಿನ್ ಪ್ರವೇಶ ತೆಗೆಯಲಾಗಿದೆ', body: `ನೀವು ಇನ್ನು ${ofSchool} ಅಡ್ಮಿನ್ ಅಲ್ಲ.` };
  },
};
