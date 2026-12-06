import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../common/time/clock.js';
import { DatabaseService } from '../../platform/database/index.js';
import { JobQueue } from '../../platform/jobs/index.js';
import { FeeReminderRepository } from './fee-reminder.repository.js';
import { SEND_REMINDERS_JOB, type SendRemindersPayload } from './fee-reminder.processor.js';
import { isWeeklyListDay, reminderWindow } from './fee-reminder.rules.js';

/** The oldest due date the weekly list looks back to: every overdue instalment counts, however old. */
const EVER = '1970-01-01';

/**
 * The daily fee sweep (PRD 8.6): finds the Institutions that have something to tell of today and queues one reminder
 * job for each, under that Institution's own settings. The job does the work, so one Institution that fails does not
 * hold back the others, and a sweep that runs twice in a day only queues jobs whose notices are already written.
 */
@Injectable()
export class FeeReminderSweep {
  private readonly logger = new Logger(FeeReminderSweep.name);

  constructor(
    private readonly reminders: FeeReminderRepository,
    private readonly database: DatabaseService,
    private readonly jobs: JobQueue,
    private readonly clock: Clock,
  ) {}

  /** Queues the day's reminder jobs; says how many Institutions have one. */
  async run(): Promise<number> {
    const day = this.clock.todayIst();
    const weekly = isWeeklyListDay(day);
    const { from, through } = reminderWindow(day);
    const institutions = await this.reminders.institutions(weekly ? EVER : from, through);
    const payload: SendRemindersPayload = { day, weekly };
    let queued = 0;
    for (const { societyId, institutionId } of institutions) {
      try {
        await this.database.transaction({ societyId, institutionIds: [institutionId] }, (tx) =>
          this.jobs.enqueue(tx, {
            kind: SEND_REMINDERS_JOB,
            societyId,
            institutionId,
            startedBy: null,
            payload,
          }),
        );
        queued++;
      } catch (error) {
        this.logger.error({ err: error, institutionId }, 'Fee reminders were not queued');
      }
    }
    return queued;
  }
}
