import { startOfIstDay } from '../../common/time/clock.js';
import type { Notice } from '../../platform/notifications/index.js';
import type { DueFollowUp } from './enquiry.repository.js';
import { ADMISSION_CATEGORY, ENQUIRY_TARGET } from './enquiry-reminder.rules.js';

/** The tab of a notice for one person: "Only for you". */
const ONLY_FOR_YOU = 1;

/**
 * The reminder to the staff member an enquiry is assigned to, on its follow-up date (PRD 7.13). It names the child and
 * nothing of the family (SDD 18). Its key is the enquiry and the day, and its time is the start of that day, so a job or a
 * sweep that runs twice in a day writes it once.
 */
export function followUpReminder(due: DueFollowUp, day: string): Notice {
  return {
    societyId: due.societyId,
    institutionId: due.institutionId,
    sourceKey: `enquiry-follow-up:${due.enquiryId}:${day}`,
    occurredAt: startOfIstDay(day),
    category: ADMISSION_CATEGORY,
    tab: ONLY_FOR_YOU,
    title: 'Admission follow-up today',
    body: `Follow up on the admission enquiry for ${due.studentName}.`,
    target: { type: ENQUIRY_TARGET, id: due.enquiryId },
    receivers: [{ userId: due.staffUserId }],
  };
}
