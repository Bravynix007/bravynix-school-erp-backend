import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../common/time/clock.js';
import { FeeReminderSweep } from './fee-reminder.sweep.js';
import { SWEEP_FROM_HOUR_IST } from './fee-reminder.rules.js';

/** How often the worker looks at the clock to see whether today's fee sweep is due. */
export const CHECK_INTERVAL_MS = 10 * 60_000;

/** The IST hour (0 to 23) of an instant. */
function istHour(instant: Date): number {
  return new Date(instant.getTime() + 330 * 60_000).getUTCHours();
}

/**
 * Runs the fee sweep once each IST day, from 9 in the morning, until it is told to stop. The day it last swept is
 * kept in memory only: a worker that restarts sweeps again, which writes no notice twice.
 */
@Injectable()
export class FeeReminderRunner {
  private readonly logger = new Logger(FeeReminderRunner.name);
  private swept: string | undefined;

  constructor(
    private readonly sweep: FeeReminderSweep,
    private readonly clock: Clock,
  ) {}

  async runUntil(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      await this.tick();
      await pause(CHECK_INTERVAL_MS, signal);
    }
  }

  /** Sweeps if today's has not run and the hour has come; a failed sweep is tried again at the next look. */
  async tick(): Promise<void> {
    const today = this.clock.todayIst();
    if (this.swept === today || istHour(this.clock.now()) < SWEEP_FROM_HOUR_IST) return;
    try {
      const queued = await this.sweep.run();
      this.swept = today;
      this.logger.log({ day: today, institutions: queued }, 'Fee reminders queued');
    } catch (error) {
      this.logger.error({ err: error }, 'The fee sweep stopped');
    }
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
}
