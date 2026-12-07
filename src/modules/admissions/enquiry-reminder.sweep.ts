import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { Clock } from '../../common/time/clock.js';
import { DatabaseService } from '../../platform/database/index.js';
import { JobQueue } from '../../platform/jobs/index.js';
import { SEND_FOLLOW_UPS_JOB, type SendFollowUpsPayload } from './enquiry-reminder.processor.js';

/**
 * The daily sweep of admission follow-ups (PRD 7.13): finds the Institutions with an open enquiry assigned to a staff
 * member whose follow-up date is today, and queues one job for each. The job does the work, so one Institution that fails
 * does not hold back the others, and a sweep that runs twice in a day only queues jobs whose notices are already written.
 */
@Injectable()
export class EnquiryReminderSweep {
  private readonly logger = new Logger(EnquiryReminderSweep.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly jobs: JobQueue,
    private readonly clock: Clock,
  ) {}

  /** Queues the day's jobs; says how many Institutions have one. */
  async run(): Promise<number> {
    const day = this.clock.todayIst();
    // Found outside any tenant through the maintenance function (migration 0074): the sweep has no Institution to ask under.
    const { rows } = await sql<{ society_id: string; institution_id: string }>`
      select * from maintenance.admission_follow_up_institutions(${day}::date)
    `.execute(this.database.db);
    const payload: SendFollowUpsPayload = { day };
    let queued = 0;
    for (const { society_id: societyId, institution_id: institutionId } of rows) {
      try {
        await this.database.transaction({ societyId, institutionIds: [institutionId] }, (tx) =>
          this.jobs.enqueue(tx, {
            kind: SEND_FOLLOW_UPS_JOB,
            societyId,
            institutionId,
            startedBy: null,
            payload,
          }),
        );
        queued++;
      } catch (error) {
        this.logger.error({ err: error, institutionId }, 'Admission follow-ups were not queued');
      }
    }
    return queued;
  }
}
