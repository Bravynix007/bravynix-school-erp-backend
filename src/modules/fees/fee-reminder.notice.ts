import { addDays } from '../../common/time/calendar-days.js';
import { startOfIstDay } from '../../common/time/clock.js';
import { formatDay } from '../../common/time/format-day.js';
import type { Notice, Receiver } from '../../platform/notifications/index.js';
import { ReminderKind } from './fee-reminder.rules.js';

/** The screens a fee notice opens (DDD 9.8): the student's Fees tab, and one receipt. */
export const FEE_ACCOUNT_TARGET = 6;
export const FEE_RECEIPT_TARGET = 7;
/** The weekly overdue list opens the Institution's Manage Fees screen; its target is the Institution (DDD 9.8). */
export const INSTITUTION_FEES_TARGET = 13;
/** The category of fee notices (DDD 9.8). */
const FEES_CATEGORY = 5;
/** The inbox tab of a notice for one person: "Only for you". */
const ONLY_FOR_YOU = 1;

/** An unpaid instalment that is to be told of. */
export interface RemindedInstalment {
  societyId: string;
  institutionId: string;
  feeAccountId: string;
  instalmentNo: number;
  dueDate: string;
  /** The first name of the student the account is for. */
  studentName: string;
}

/**
 * The reminder of one instalment (PRD 8.6): when it is due soon, today, and when it became overdue. It says the date
 * and nothing of amounts (SDD 18); the Fees tab shows them. Its key is the instalment and its kind, and its time is the
 * day it is about (the day after the due date for an overdue one), so a rerun of the sweep, on that day or the next,
 * writes nothing twice.
 */
export function instalmentReminder(
  kind: ReminderKind,
  today: string,
  instalment: RemindedInstalment,
  receivers: readonly Receiver[],
): Notice {
  const due = formatDay(instalment.dueDate);
  const text = {
    [ReminderKind.Before]: ['Fee due soon', `${instalment.studentName}'s fee is due on ${due}.`],
    [ReminderKind.Due]: ['Fee due today', `${instalment.studentName}'s fee is due today.`],
    [ReminderKind.Overdue]: [
      'Fee overdue',
      `${instalment.studentName}'s fee was due on ${due} and is not paid yet.`,
    ],
  }[kind];
  return {
    societyId: instalment.societyId,
    institutionId: instalment.institutionId,
    sourceKey: `fee:${kind.toString()}:${instalment.feeAccountId}:${instalment.instalmentNo.toString()}`,
    occurredAt: startOfIstDay(
      kind === ReminderKind.Overdue ? addDays(instalment.dueDate, 1) : today,
    ),
    category: FEES_CATEGORY,
    tab: ONLY_FOR_YOU,
    title: text[0]!,
    body: text[1]!,
    target: { type: FEE_ACCOUNT_TARGET, id: instalment.feeAccountId },
    receivers: [...receivers],
  };
}

/** The notice that a payment was recorded (PRD 8.6), with the receipt it opens and no amount. */
export function paymentRecordedNotice(
  receipt: { id: string; societyId: string; institutionId: string; createdAt: Date },
  studentName: string,
  receivers: readonly Receiver[],
): Notice {
  return {
    societyId: receipt.societyId,
    institutionId: receipt.institutionId,
    sourceKey: `fee-receipt:${receipt.id}`,
    occurredAt: receipt.createdAt,
    category: FEES_CATEGORY,
    tab: ONLY_FOR_YOU,
    title: 'Payment received',
    body: `A payment for ${studentName} was recorded. The receipt is ready in Fees.`,
    target: { type: FEE_RECEIPT_TARGET, id: receipt.id },
    receivers: [...receivers],
  };
}

/** The weekly list for an Institution's admins: how many students have a fee overdue (PRD 8.6, plan decision 8). */
export function overdueListNotice(
  societyId: string,
  institutionId: string,
  today: string,
  students: number,
  receivers: readonly Receiver[],
): Notice {
  return {
    societyId,
    institutionId,
    sourceKey: `fee-overdue-list:${institutionId}`,
    occurredAt: startOfIstDay(today),
    category: FEES_CATEGORY,
    tab: ONLY_FOR_YOU,
    title: 'Fees overdue',
    body: `${students.toString()} ${students === 1 ? 'student has' : 'students have'} a fee overdue.`,
    target: { type: INSTITUTION_FEES_TARGET, id: institutionId },
    receivers: [...receivers],
  };
}
