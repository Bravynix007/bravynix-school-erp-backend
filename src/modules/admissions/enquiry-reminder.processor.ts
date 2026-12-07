import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { isUuid } from '../../common/ids/ids.js';
import { isCalendarDate } from '../../common/validation/calendar-date.js';
import { DatabaseService, type TenantContext } from '../../platform/database/index.js';
import {
  JobRegistry,
  type ClaimedJob,
  type JobHandler,
  type JobLease,
} from '../../platform/jobs/index.js';
import { Notifications } from '../../platform/notifications/index.js';
import { followUpReminder } from './enquiry-reminder.notice.js';
import { EnquiryRepository } from './enquiry.repository.js';

/** The kind of job that writes one Institution's admission follow-up reminders for one day (PRD 7.13). */
export const SEND_FOLLOW_UPS_JOB = 'admissions.send_follow_ups';

export interface SendFollowUpsPayload {
  day: string;
}

function payloadOf(job: ClaimedJob): SendFollowUpsPayload {
  const { day } = (job.payload ?? {}) as Partial<SendFollowUpsPayload>;
  if (typeof day !== 'string' || !isCalendarDate(day)) {
    throw new Error('A follow-up reminder job needs a day');
  }
  if (!job.institutionId || !isUuid(job.institutionId)) {
    throw new Error('A follow-up reminder job needs an Institution');
  }
  return { day };
}

/**
 * The worker side of the admission follow-up reminder (PRD 7.13): for one Institution and one day it tells each assigned
 * staff member of the open enquiries whose follow-up date is that day. The notices are jobs saved in this job's
 * transaction, so a job that fails writes none, and a job that runs again writes nothing twice (the notice's key is the
 * enquiry and the day).
 */
@Injectable()
export class EnquiryReminderProcessor implements JobHandler, OnModuleInit {
  readonly kind = SEND_FOLLOW_UPS_JOB;
  private readonly logger = new Logger(EnquiryReminderProcessor.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly enquiries: EnquiryRepository,
    private readonly notifications: Notifications,
    private readonly registry: JobRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async run(job: ClaimedJob, lease: JobLease): Promise<void> {
    const { day } = payloadOf(job);
    // The job reads every enquiry of the Institution, as its Owner would (the policy of 0074 lets an Owner see all of them).
    const tenant: TenantContext = {
      societyId: job.societyId,
      institutionIds: [job.institutionId!],
      roleCode: 2,
    };
    await lease.keep();
    await this.database.transaction(tenant, async (tx) => {
      for (const due of await this.enquiries.dueOn(tx, day)) {
        await this.notifications.notify(tx, followUpReminder(due, day), null);
      }
    });
  }

  fail(job: ClaimedJob, reason: string): Promise<void> {
    this.logger.error(
      { jobId: job.id, reason },
      'Admission follow-up reminders could not be written',
    );
    return Promise.resolve();
  }
}
