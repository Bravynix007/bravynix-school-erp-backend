import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../common/time/clock.js';
import { DailySweepRunner } from '../../platform/sweeps/index.js';
import { EnquiryReminderSweep } from './enquiry-reminder.sweep.js';

/** Runs the follow-up sweep once each IST day, in the hours reminders go out in (`DailySweepRunner`). */
@Injectable()
export class EnquiryReminderRunner extends DailySweepRunner {
  constructor(sweep: EnquiryReminderSweep, clock: Clock) {
    super(sweep, clock, {
      logger: new Logger(EnquiryReminderRunner.name),
      queued: 'Admission follow-ups queued',
      failed: 'The admission follow-up sweep stopped',
    });
  }
}
