import {
  FEE_ACCOUNT_TARGET,
  FEE_RECEIPT_TARGET,
  instalmentReminder,
  overdueListNotice,
  paymentRecordedNotice,
} from './fee-reminder.notice.js';
import { ReminderKind } from './fee-reminder.rules.js';
import { checkNotice } from '../../platform/notifications/notifications.rules.js';

const ids = {
  society: '00000000-0000-4000-8000-000000000001',
  institution: '00000000-0000-4000-8000-000000000002',
  account: '00000000-0000-4000-8000-000000000003',
  receipt: '00000000-0000-4000-8000-000000000004',
  parent: '00000000-0000-4000-8000-000000000005',
  student: '00000000-0000-4000-8000-000000000006',
};
const instalment = {
  societyId: ids.society,
  institutionId: ids.institution,
  feeAccountId: ids.account,
  instalmentNo: 2,
  dueDate: '2026-06-13',
  studentName: 'Diya',
};
const receivers = [{ userId: ids.parent, studentId: ids.student }];

describe('fee notices', () => {
  it('reminds of an instalment due in 3 days on the day, opening the Fees tab, with no amount', () => {
    const notice = instalmentReminder(ReminderKind.Before, '2026-06-10', instalment, receivers);
    expect(notice).toMatchObject({
      sourceKey: `fee:1:${ids.account}:2`,
      category: 5,
      tab: 1,
      title: 'Fee due soon',
      body: "Diya's fee is due on 13 Jun 2026.",
      target: { type: FEE_ACCOUNT_TARGET, id: ids.account },
      receivers,
    });
    expect(notice.occurredAt.toISOString()).toBe('2026-06-09T18:30:00.000Z');
    expect(() => checkNotice(notice)).not.toThrow();
  });

  it('reminds on the due date', () => {
    const notice = instalmentReminder(ReminderKind.Due, '2026-06-13', instalment, receivers);
    expect(notice).toMatchObject({ title: 'Fee due today', body: "Diya's fee is due today." });
    expect(notice.occurredAt.toISOString()).toBe('2026-06-12T18:30:00.000Z');
  });

  it('stamps an overdue notice with the day after the due date, whichever day it is written on', () => {
    const first = instalmentReminder(ReminderKind.Overdue, '2026-06-14', instalment, receivers);
    const later = instalmentReminder(ReminderKind.Overdue, '2026-06-17', instalment, receivers);
    expect(first.title).toBe('Fee overdue');
    expect(first.body).toBe("Diya's fee was due on 13 Jun 2026 and is not paid yet.");
    expect(first.body).not.toMatch(/late fee|penalty/i);
    expect(first.occurredAt.toISOString()).toBe('2026-06-13T18:30:00.000Z');
    expect(later.occurredAt).toEqual(first.occurredAt);
    expect(later.sourceKey).toBe(first.sourceKey);
  });

  it('gives each kind and instalment its own key', () => {
    const keys = new Set([
      instalmentReminder(ReminderKind.Before, '2026-06-10', instalment, receivers).sourceKey,
      instalmentReminder(ReminderKind.Due, '2026-06-13', instalment, receivers).sourceKey,
      instalmentReminder(ReminderKind.Overdue, '2026-06-14', instalment, receivers).sourceKey,
      instalmentReminder(
        ReminderKind.Due,
        '2026-06-13',
        { ...instalment, instalmentNo: 3 },
        receivers,
      ).sourceKey,
    ]);
    expect(keys.size).toBe(4);
  });

  it('tells of a recorded payment with the receipt it opens, and no amount or number', () => {
    const notice = paymentRecordedNotice(
      {
        id: ids.receipt,
        societyId: ids.society,
        institutionId: ids.institution,
        createdAt: new Date('2026-06-01T05:00:00.000Z'),
      },
      'Diya',
      receivers,
    );
    expect(notice).toMatchObject({
      sourceKey: `fee-receipt:${ids.receipt}`,
      title: 'Payment received',
      target: { type: FEE_RECEIPT_TARGET, id: ids.receipt },
      receivers,
    });
    expect(notice.body).not.toMatch(/\d/);
    expect(notice.occurredAt.toISOString()).toBe('2026-06-01T05:00:00.000Z');
    expect(() => checkNotice(notice)).not.toThrow();
  });

  it('counts the overdue students for the admins, once a week, with no screen to open', () => {
    const admin = [{ userId: ids.parent }];
    const many = overdueListNotice(ids.society, ids.institution, '2026-06-08', 12, admin);
    expect(many).toMatchObject({
      sourceKey: `fee-overdue-list:${ids.institution}`,
      title: 'Fees overdue',
      body: '12 students have a fee overdue.',
      receivers: admin,
    });
    expect(many.target).toBeUndefined();
    expect(many.occurredAt.toISOString()).toBe('2026-06-07T18:30:00.000Z');
    expect(overdueListNotice(ids.society, ids.institution, '2026-06-08', 1, admin).body).toBe(
      '1 student has a fee overdue.',
    );
    expect(() => checkNotice(many)).not.toThrow();
  });
});
