import { formatDay } from '../../common/time/format-day.js';
import { toIstDate } from '../../common/time/clock.js';
import type { EmailMessage } from '../email/email-sender.js';

/**
 * What a Society's Owners are told about the deletion of its data (design 4, decision D4). Their logins are stopped,
 * so each mail says all there is to know, and carries no link.
 */

const day = (instant: Date): string => formatDay(toIstDate(instant));

function mail(
  to: string,
  template: string,
  subject: string,
  societyName: string,
  lines: readonly string[],
): EmailMessage {
  return { to, template, subject, text: lines.join('\n'), variables: { society: societyName } };
}

export function deletionScheduledEmail(to: string, societyName: string, dueAt: Date): EmailMessage {
  return mail(
    to,
    'society-deletion-scheduled',
    `The data of ${societyName} will be deleted on ${day(dueAt)}`,
    societyName,
    [
      `BravyNix has scheduled the deletion of all data of ${societyName} and its schools from BravyNix School ERP.`,
      '',
      `It will be deleted on ${day(dueAt)} at 2:30 AM (India time), and cannot be recovered after that.`,
      '',
      'If you did not expect this, or need a copy of your records, contact BravyNix support before that date.',
    ],
  );
}

export function deletionReminderEmail(to: string, societyName: string, dueAt: Date): EmailMessage {
  return mail(
    to,
    'society-deletion-reminder',
    `Reminder: the data of ${societyName} will be deleted on ${day(dueAt)}`,
    societyName,
    [
      `All data of ${societyName} and its schools will be deleted from BravyNix School ERP on ${day(dueAt)} at 2:30 AM (India time).`,
      '',
      'It cannot be recovered after that. If you need a copy of your records, or this should not happen, contact BravyNix support now.',
    ],
  );
}

export function deletionCancelledEmail(to: string, societyName: string): EmailMessage {
  return mail(
    to,
    'society-deletion-cancelled',
    `The deletion of the data of ${societyName} was cancelled`,
    societyName,
    [
      `The scheduled deletion of the data of ${societyName} from BravyNix School ERP was cancelled. Nothing was deleted.`,
      '',
      'If you have questions, contact BravyNix support.',
    ],
  );
}

export function deletionDoneEmail(to: string, societyName: string): EmailMessage {
  return mail(
    to,
    'society-deletion-done',
    `The data of ${societyName} has been deleted`,
    societyName,
    [
      `All data of ${societyName} and its schools has been deleted from BravyNix School ERP.`,
      '',
      'Copies in database backups are removed within 14 days.',
    ],
  );
}
