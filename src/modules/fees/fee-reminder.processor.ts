import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { isUuid } from '../../common/ids/ids.js';
import { isCalendarDate } from '../../common/validation/calendar-date.js';
import { DatabaseService, type TenantContext, type Tx } from '../../platform/database/index.js';
import { GrantDirectory } from '../../platform/identity/index.js';
import {
  JobRegistry,
  type ClaimedJob,
  type JobHandler,
  type JobLease,
} from '../../platform/jobs/index.js';
import { Notifications } from '../../platform/notifications/index.js';
import { FeePeople, type FeeGuardians } from './fee-people.js';
import { instalmentReminder, overdueListNotice } from './fee-reminder.notice.js';
import { FeeReminderRepository } from './fee-reminder.repository.js';
import { reminderKind, reminderWindow } from './fee-reminder.rules.js';

/** The kind of job that writes one Institution's fee reminders for one day (PRD 8.6). */
export const SEND_REMINDERS_JOB = 'fees.send_reminders';

/** Enrolments looked up for their guardians at once. */
const LOOKUP_BATCH = 1000;

/** What the job needs: the IST day it is for, and whether the weekly list of overdue students goes out with it. */
export interface SendRemindersPayload {
  day: string;
  weekly: boolean;
}

function payloadOf(job: ClaimedJob): SendRemindersPayload {
  const { day, weekly } = (job.payload ?? {}) as Partial<SendRemindersPayload>;
  if (typeof day !== 'string' || !isCalendarDate(day) || typeof weekly !== 'boolean') {
    throw new Error('A reminder job needs a day and whether the weekly list goes with it');
  }
  if (!job.institutionId || !isUuid(job.institutionId)) {
    throw new Error('A reminder job needs an Institution');
  }
  return { day, weekly };
}

/**
 * The worker side of the fee reminders (PRD 8.6, plan B7). For one Institution and one day it tells the guardians of
 * each unpaid instalment that is due in 3 days, due today or newly overdue (once per instalment: the notice's key and
 * time are the instalment's, so a job that runs again, or the next day's job, adds nothing twice), and on the weekly
 * day it tells the Institution's admins how many students have a fee overdue. The notices are jobs saved in this job's
 * transaction, so a job that fails writes none. A child whose app access is blocked is not told of (the screen the notice
 * opens is refused to the parent). No late fee is charged or mentioned.
 */
@Injectable()
export class FeeReminderProcessor implements JobHandler, OnModuleInit {
  readonly kind = SEND_REMINDERS_JOB;
  private readonly logger = new Logger(FeeReminderProcessor.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly reminders: FeeReminderRepository,
    private readonly people: FeePeople,
    private readonly notifications: Notifications,
    private readonly grants: GrantDirectory,
    private readonly registry: JobRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async run(job: ClaimedJob, lease: JobLease): Promise<void> {
    const { day, weekly } = payloadOf(job);
    const tenant: TenantContext = {
      societyId: job.societyId,
      institutionIds: [job.institutionId!],
    };
    await lease.keep();
    await this.database.transaction(tenant, async (tx) => {
      await this.remindInstalments(tx, day);
      if (weekly) await this.listOverdue(tx, job.societyId, job.institutionId!, day);
    });
  }

  fail(job: ClaimedJob, reason: string): Promise<void> {
    this.logger.error({ jobId: job.id, reason }, 'Fee reminders could not be written');
    return Promise.resolve();
  }

  private async remindInstalments(tx: Tx, day: string): Promise<void> {
    const { from, through } = reminderWindow(day);
    const unpaid = await this.reminders.unpaid(tx, from, through);
    const guardians = await this.guardiansOf(tx, [
      ...new Set(unpaid.map((row) => row.studentEnrolmentId)),
    ]);
    for (const row of unpaid) {
      const kind = reminderKind(row.dueDate, day);
      const student = guardians.get(row.studentEnrolmentId);
      if (kind === undefined || student === undefined) continue;
      await this.notifications.notify(
        tx,
        instalmentReminder(
          kind,
          day,
          { ...row, studentName: student.firstName },
          student.userIds.map((userId) => ({ userId, studentId: student.studentId })),
        ),
        null,
      );
    }
  }

  private async listOverdue(
    tx: Tx,
    societyId: string,
    institutionId: string,
    day: string,
  ): Promise<void> {
    const students = await this.reminders.overdueStudents(tx, day);
    if (students === 0) return;
    const admins = await this.grants.adminIdsOf(societyId, institutionId, tx);
    await this.notifications.notify(
      tx,
      overdueListNotice(
        societyId,
        institutionId,
        day,
        students,
        admins.map((userId) => ({ userId })),
      ),
      null,
    );
  }

  private async guardiansOf(
    tx: Tx,
    enrolmentIds: readonly string[],
  ): Promise<Map<string, FeeGuardians>> {
    const found = new Map<string, FeeGuardians>();
    for (let from = 0; from < enrolmentIds.length; from += LOOKUP_BATCH) {
      for (const student of await this.people.guardiansOf(
        tx,
        enrolmentIds.slice(from, from + LOOKUP_BATCH),
        true,
      )) {
        found.set(student.studentEnrolmentId, student);
      }
    }
    return found;
  }
}
