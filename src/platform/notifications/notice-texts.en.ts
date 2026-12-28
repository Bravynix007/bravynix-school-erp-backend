import { formatDay } from '../../common/time/format-day.js';
import type { NoticeCatalogue } from './notice-templates.js';

/** The first day, or both ends of a stretch. */
const days = (start: string, end: string): string =>
  start === end ? formatDay(start) : `${formatDay(start)} to ${formatDay(end)}`;

/** What a parent's report of an assistant answer is for, by its reason code; also used by the email about it. */
export function englishReportReason(reason: number): string {
  switch (reason) {
    case 1:
      return 'Wrong answer';
    case 2:
      return 'Suspicious or unsafe';
    default:
      return 'Other';
  }
}

export const ENGLISH_NOTICES: NoticeCatalogue = {
  'attendance.absent': ({ firstName, date }) => ({
    title: 'Marked absent',
    body: `${firstName} was marked absent on ${formatDay(date)}.`,
  }),
  'diary.entry': ({ subjectName, date }) => ({
    title: 'New diary entry',
    body: `${subjectName}: a diary entry for ${formatDay(date)}.`,
  }),
  'fees.due_soon': ({ studentName, dueDate }) => ({
    title: 'Fee due soon',
    body: `${studentName}'s fee is due on ${formatDay(dueDate)}.`,
  }),
  'fees.due_today': ({ studentName }) => ({
    title: 'Fee due today',
    body: `${studentName}'s fee is due today.`,
  }),
  'fees.overdue': ({ studentName, dueDate }) => ({
    title: 'Fee overdue',
    body: `${studentName}'s fee was due on ${formatDay(dueDate)} and is not paid yet.`,
  }),
  'fees.payment_recorded': ({ studentName }) => ({
    title: 'Payment received',
    body: `A payment for ${studentName} was recorded. The receipt is ready in Fees.`,
  }),
  'fees.overdue_list': ({ students }) => ({
    title: 'Fees overdue',
    body: `${students.toString()} ${students === 1 ? 'student has' : 'students have'} a fee overdue.`,
  }),
  'events.notice': ({ change, isHoliday, title, startDate, endDate, venue }) => {
    const created = isHoliday ? 'Holiday' : 'New event';
    const lead = { created, updated: 'Updated', cancelled: 'Holiday cancelled' }[change];
    const when = days(startDate, endDate);
    return {
      title: `${lead}: ${title}`,
      body:
        change === 'cancelled'
          ? `The holiday on ${when} is cancelled for your child.`
          : venue === null
            ? when
            : `${when} at ${venue}`,
    };
  },
  'exams.datesheet_published': ({ examName, startDate, endDate }) => ({
    title: 'Exam datesheet published',
    body: `${examName}: ${days(startDate, endDate)}.`,
  }),
  'exams.datesheet_paper': ({ examName, subjectName, change }) => ({
    title: 'Exam datesheet updated',
    body: `${examName}: the ${subjectName} paper was ${change}.`,
  }),
  'exams.result_published': ({ examName }) => ({
    title: 'Exam result published',
    body: `${examName}: the result is out.`,
  }),
  'exams.marks_sheet': ({ event, examName, subjectName, sectionLabel }) => ({
    title: event === 'submitted' ? 'Marks submitted' : 'Marks changed',
    body: `${examName}: the ${subjectName} marks of ${sectionLabel} were ${
      event === 'submitted' ? 'submitted for checking' : 'changed after they were submitted'
    }.`,
  }),
  'billing.due_raised': ({ institutionName }) => ({
    title: 'New platform due',
    body: `A platform due was raised for ${institutionName}. Open Platform dues to see it.`,
  }),
  'ai.cap': ({ institutionName, reached }) =>
    reached
      ? {
          title: 'Assistant limit reached',
          body: `Parents at ${institutionName} cannot ask the assistant more questions until next month. Ask BravyNix if the limit should be raised.`,
        }
      : {
          title: 'Assistant use at 80% of the limit',
          body: `Questions to the assistant at ${institutionName} have reached 80% of this month's limit.`,
        },
  'ai.report': ({ institutionName, reason }) => ({
    title: 'Assistant answer reported',
    body: `A parent reported an answer of the assistant at ${institutionName} (${englishReportReason(reason)}). Open AI reports to see it.`,
  }),
  'admissions.follow_up': ({ studentName }) => ({
    title: 'Admission follow-up today',
    body: `Follow up on the admission enquiry for ${studentName}.`,
  }),
  'people.admin_access': ({ granted, institutionName }) => {
    const school = institutionName || 'the school';
    return granted
      ? { title: 'Admin access given', body: `You are now an Admin of ${school}.` }
      : { title: 'Admin access removed', body: `You are no longer an Admin of ${school}.` };
  },
};
