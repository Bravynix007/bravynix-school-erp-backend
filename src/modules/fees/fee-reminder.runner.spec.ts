import { FixedClock } from '../../common/time/clock.js';
import { FeeReminderRunner } from './fee-reminder.runner.js';
import type { FeeReminderSweep } from './fee-reminder.sweep.js';

describe('FeeReminderRunner', () => {
  it('runs the fee sweep once on a day, in the morning', async () => {
    const run = vi.fn<FeeReminderSweep['run']>().mockResolvedValue(2);
    const runner = new FeeReminderRunner(
      { run } as unknown as FeeReminderSweep,
      new FixedClock('2026-06-10T04:00:00.000Z'),
    );
    await runner.tick();
    await runner.tick();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
