import { Logger } from '@nestjs/common';
import { FixedClock } from '../../common/time/clock.js';
import {
  CHECK_INTERVAL_MS,
  DailySweepRunner,
  isSweepHour,
  type DailySweep,
} from './daily-sweep-runner.js';

function build(start: string) {
  const clock = new FixedClock(start);
  const run = vi.fn<DailySweep['run']>().mockResolvedValue(1);
  const logger = new Logger('test');
  return {
    runner: new DailySweepRunner({ run }, clock, {
      logger,
      queued: 'Queued',
      failed: 'Stopped',
    }),
    clock,
    run,
  };
}

describe('isSweepHour', () => {
  it('goes from 8 in the morning up to, not including, 9 at night', () => {
    expect([7, 8, 12, 20, 21, 22, 0].map(isSweepHour)).toEqual([
      false,
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
  });
});

describe('DailySweepRunner', () => {
  afterEach(() => vi.useRealTimers());

  it('waits for 8 in the morning in India, then sweeps once for the day', async () => {
    const t = build('2026-06-10T02:29:00.000Z');
    await t.runner.tick();
    expect(t.run).not.toHaveBeenCalled();
    t.clock.set('2026-06-10T02:30:00.000Z');
    await t.runner.tick();
    await t.runner.tick();
    expect(t.run).toHaveBeenCalledTimes(1);
  });

  it('does not sweep at or after 9 at night, and not at all that day when it was missed', async () => {
    const t = build('2026-06-10T15:29:00.000Z');
    await t.runner.tick();
    expect(t.run).toHaveBeenCalledTimes(1);
    const late = build('2026-06-10T15:30:00.000Z');
    await late.runner.tick();
    late.clock.set('2026-06-10T18:00:00.000Z');
    await late.runner.tick();
    expect(late.run).not.toHaveBeenCalled();
    late.clock.set('2026-06-11T02:30:00.000Z');
    await late.runner.tick();
    expect(late.run).toHaveBeenCalledTimes(1);
  });

  it('sweeps again the next day', async () => {
    const t = build('2026-06-10T04:00:00.000Z');
    await t.runner.tick();
    t.clock.set('2026-06-11T04:00:00.000Z');
    await t.runner.tick();
    expect(t.run).toHaveBeenCalledTimes(2);
  });

  it('counts the day in India, not in UTC', async () => {
    const t = build('2026-06-10T03:30:00.000Z');
    await t.runner.tick();
    t.clock.set('2026-06-10T21:00:00.000Z');
    await t.runner.tick();
    expect(t.run).toHaveBeenCalledTimes(1);
  });

  it('tries again at the next look when a sweep fails', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const t = build('2026-06-10T04:00:00.000Z');
    t.run.mockRejectedValueOnce(new Error('down'));
    await t.runner.tick();
    await t.runner.tick();
    expect(t.run).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it('looks at once, then every 10 minutes, until it is told to stop', async () => {
    vi.useFakeTimers();
    const t = build('2026-06-10T04:00:00.000Z');
    const stop = new AbortController();
    const done = t.runner.runUntil(stop.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.run).toHaveBeenCalledTimes(1);
    t.clock.set('2026-06-11T04:00:00.000Z');
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(t.run).toHaveBeenCalledTimes(2);
    stop.abort();
    await done;
    expect(t.run).toHaveBeenCalledTimes(2);
  });
});
