import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../common/time/clock.js';
import { DailySweepRunner } from '../../platform/sweeps/index.js';
import { FeeReminderSweep } from './fee-reminder.sweep.js';

/** Runs the fee sweep once each IST day, in the hours reminders go out in (`DailySweepRunner`). */
@Injectable()
export class FeeReminderRunner extends DailySweepRunner {
  constructor(sweep: FeeReminderSweep, clock: Clock) {
    super(sweep, clock, {
      logger: new Logger(FeeReminderRunner.name),
      queued: 'Fee reminders queued',
      failed: 'The fee sweep stopped',
    });
  }
}
