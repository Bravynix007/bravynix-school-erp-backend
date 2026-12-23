import { Logger } from '@nestjs/common';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { GrantDirectory } from '../../platform/identity/index.js';
import type { ClaimedJob, JobLease, JobRegistry } from '../../platform/jobs/index.js';
import type { Notifications } from '../../platform/notifications/index.js';
import type { FeeGuardians, FeePeople } from './fee-people.js';
import { FeeReminderProcessor, SEND_REMINDERS_JOB } from './fee-reminder.processor.js';
import type { FeeReminderRepository, UnpaidInstalmentRow } from './fee-reminder.repository.js';

const tx = {} as Tx;
const SOCIETY = '11111111-1111-4111-8111-111111111111';
const INSTITUTION = '22222222-2222-4222-8222-222222222222';
const ACCOUNT = '33333333-3333-4333-8333-333333333333';
const PARENT = '44444444-4444-4444-8444-444444444444';
const STUDENT = '55555555-5555-4555-8555-555555555555';
const ADMIN = '66666666-6666-4666-8666-666666666666';
const DAY = '2026-06-10';

const instalment = (dueDate: string, no = 1, enrolment = 'enr-1'): UnpaidInstalmentRow => ({
  societyId: SOCIETY,
  institutionId: INSTITUTION,
  feeAccountId: ACCOUNT,
  instalmentNo: no,
  dueDate,
  studentEnrolmentId: enrolment,
});
const guardians = (enrolment = 'enr-1'): FeeGuardians => ({
  studentEnrolmentId: enrolment,
  studentId: STUDENT,
  firstName: 'Diya',
  userIds: [PARENT],
});
const job = (payload: unknown = { day: DAY, weekly: false }): ClaimedJob => ({
  id: 'job-1',
  kind: SEND_REMINDERS_JOB,
  societyId: SOCIETY,
  institutionId: INSTITUTION,
  startedBy: null,
  payload,
  attempts: 1,
});
const lease: JobLease = { keep: () => Promise.resolve() };

function build(
  options: { unpaid?: UnpaidInstalmentRow[]; guardians?: FeeGuardians[]; overdue?: number } = {},
) {
  const unpaid = vi.fn<FeeReminderRepository['unpaid']>().mockResolvedValue(options.unpaid ?? []);
  const overdueStudents = vi
    .fn<FeeReminderRepository['overdueStudents']>()
    .mockResolvedValue(options.overdue ?? 0);
  const guardiansOf = vi
    .fn<FeePeople['guardiansOf']>()
    .mockImplementation((_tx, enrolments) =>
      Promise.resolve(
        (options.guardians ?? [guardians()]).filter((g) =>
          enrolments.includes(g.studentEnrolmentId),
        ),
      ),
    );
  const notify = vi.fn<Notifications['notify']>().mockResolvedValue('notify-job');
  const adminIdsOf = vi.fn<GrantDirectory['adminIdsOf']>().mockResolvedValue([ADMIN]);
  const transaction = vi.fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>((_t, work) =>
    work(tx),
  );
  const register = vi.fn<JobRegistry['register']>();
  const processor = new FeeReminderProcessor(
    { transaction } as unknown as DatabaseService,
    { unpaid, overdueStudents } as unknown as FeeReminderRepository,
    { guardiansOf } as unknown as FeePeople,
    { notify } as unknown as Notifications,
    { adminIdsOf } as unknown as GrantDirectory,
    { register } as unknown as JobRegistry,
  );
  return {
    processor,
    unpaid,
    overdueStudents,
    guardiansOf,
    notify,
    adminIdsOf,
    transaction,
    register,
  };
}

describe('FeeReminderProcessor', () => {
  it('registers itself for its kind of job when the module starts', () => {
    const t = build();
    t.processor.onModuleInit();
    expect(t.register).toHaveBeenCalledWith(t.processor);
    expect(t.processor.kind).toBe('fees.send_reminders');
  });

  it('works under the Institution of the job, reading the window of the day', async () => {
    const t = build();
    await t.processor.run(job(), lease);
    expect(t.transaction.mock.calls[0]![0]).toEqual({
      societyId: SOCIETY,
      institutionIds: [INSTITUTION],
    });
    expect(t.unpaid).toHaveBeenCalledWith(tx, '2026-06-03', '2026-06-13');
  });

  it('tells the guardians of an instalment due in 3 days, due today and overdue, each in its own notice', async () => {
    const t = build({
      unpaid: [
        instalment('2026-06-09', 1),
        instalment('2026-06-10', 2),
        instalment('2026-06-13', 3),
      ],
    });
    await t.processor.run(job(), lease);
    expect(t.notify).toHaveBeenCalledTimes(3);
    expect(t.notify.mock.calls.map(([, notice]) => notice.title)).toEqual([
      'Fee overdue',
      'Fee due today',
      'Fee due soon',
    ]);
    expect(t.notify.mock.calls[0]![1]).toMatchObject({
      institutionId: INSTITUTION,
      target: { type: 6, id: ACCOUNT },
      receivers: [{ userId: PARENT, studentId: STUDENT }],
    });
    expect(t.notify.mock.calls[0]![2]).toBeNull();
  });

  it('says nothing of an instalment that is not due in 3 days, today or overdue', async () => {
    const t = build({ unpaid: [instalment('2026-06-11'), instalment('2026-06-12')] });
    await t.processor.run(job(), lease);
    expect(t.notify).not.toHaveBeenCalled();
  });

  it('says nothing of a student nobody can sign in for', async () => {
    const t = build({ unpaid: [instalment('2026-06-10')], guardians: [] });
    await t.processor.run(job(), lease);
    expect(t.notify).not.toHaveBeenCalled();
  });

  it('looks guardians up once for each student and in batches', async () => {
    const many = Array.from({ length: 2500 }, (_unused, index) =>
      instalment('2026-06-10', 1, `enr-${index.toString()}`),
    );
    const t = build({ unpaid: [...many, instalment('2026-06-13', 2, 'enr-0')], guardians: [] });
    await t.processor.run(job(), lease);
    expect(t.guardiansOf.mock.calls.map(([, ids]) => ids.length)).toEqual([1000, 1000, 500]);
  });

  it('sends the weekly count to the admins only on the weekly day, and only when someone is overdue', async () => {
    const quiet = build({ overdue: 4 });
    await quiet.processor.run(job(), lease);
    expect(quiet.overdueStudents).not.toHaveBeenCalled();
    expect(quiet.notify).not.toHaveBeenCalled();

    const none = build({ overdue: 0 });
    await none.processor.run(job({ day: '2026-06-08', weekly: true }), lease);
    expect(none.notify).not.toHaveBeenCalled();

    const weekly = build({ overdue: 4 });
    await weekly.processor.run(job({ day: '2026-06-08', weekly: true }), lease);
    expect(weekly.overdueStudents).toHaveBeenCalledWith(tx, '2026-06-08');
    expect(weekly.adminIdsOf).toHaveBeenCalledWith(SOCIETY, INSTITUTION, tx);
    expect(weekly.notify).toHaveBeenCalledTimes(1);
    expect(weekly.notify.mock.calls[0]![1]).toMatchObject({
      title: 'Fees overdue',
      body: '4 students have a fee overdue.',
      receivers: [{ userId: ADMIN }],
    });
  });

  it('refuses a payload without a real day or the weekly flag', async () => {
    const t = build();
    await expect(t.processor.run(job({ day: '2026-02-30', weekly: false }), lease)).rejects.toThrow(
      /needs a day/,
    );
    await expect(t.processor.run(job({ day: DAY }), lease)).rejects.toThrow(/needs a day/);
    await expect(t.processor.run({ ...job(), institutionId: null }, lease)).rejects.toThrow(
      /Institution/,
    );
  });

  it('logs a failure and settles nothing else', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await build().processor.fail(job(), 'gave up');
    expect(error).toHaveBeenCalledWith(
      { jobId: 'job-1', reason: 'gave up' },
      'Fee reminders could not be written',
    );
    error.mockRestore();
  });
});
