import type { Logger } from '@nestjs/common';
import { Clock } from '../../common/time/clock.js';
import { pause } from '../../common/time/pause.js';

/** How often the worker looks at the clock to see whether today's sweep is due. */
export const CHECK_INTERVAL_MS = 10 * 60_000;

/**
 * The hours of the IST day (0 to 23) in which a daily reminder sweep runs: from 8 in the morning up to, not including, 9
 * at night (owner decision of 6 Dec 2026), so a phone is not woken at night. A day the sweep did not run in that window is
 * not made up: what it looks for has either a look-back or a date that has passed.
 */
export const SWEEP_FROM_HOUR_IST = 8;
export const SWEEP_UNTIL_HOUR_IST = 21;

/** Whether the IST hour (0 to 23) is inside the hours reminders go out in. */
export function isSweepHour(hourIst: number): boolean {
  return hourIst >= SWEEP_FROM_HOUR_IST && hourIst < SWEEP_UNTIL_HOUR_IST;
}

/** The IST hour (0 to 23) of an instant. */
export function istHour(instant: Date): number {
  return new Date(instant.getTime() + 330 * 60_000).getUTCHours();
}

/** What a daily sweep is to the runner: something to run, which says how many Institutions it queued work for. */
export interface DailySweep {
  run(): Promise<number>;
}

/** How a runner names its sweep in the log. */
export interface DailySweepLog {
  logger: Logger;
  /** Said when a day's sweep has queued its jobs. */
  queued: string;
  /** Said when a sweep failed and will be tried again at the next look. */
  failed: string;
}

/**
 * Runs a sweep once each IST day, inside the sweep hours, until it is told to stop. The day it last swept is kept in
 * memory only: a worker that restarts sweeps again, which writes no notice twice. The fee reminders and the admission
 * follow-ups each have one, with their own sweep.
 */
export class DailySweepRunner {
  private swept: string | undefined;

  constructor(
    private readonly sweep: DailySweep,
    private readonly clock: Clock,
    private readonly log: DailySweepLog,
  ) {}

  async runUntil(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      await this.tick();
      await pause(CHECK_INTERVAL_MS, signal);
    }
  }

  /** Sweeps if today's has not run and it is a sweep hour; a failed sweep is tried again at the next look. */
  async tick(): Promise<void> {
    const today = this.clock.todayIst();
    if (this.swept === today || !isSweepHour(istHour(this.clock.now()))) return;
    try {
      const queued = await this.sweep.run();
      this.swept = today;
      this.log.logger.log({ day: today, institutions: queued }, this.log.queued);
    } catch (error) {
      this.log.logger.error({ err: error }, this.log.failed);
    }
  }
}
