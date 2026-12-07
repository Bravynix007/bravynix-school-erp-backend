import { FixedClock } from '../../common/time/clock.js';
import { EnquiryReminderRunner } from './enquiry-reminder.runner.js';
import type { EnquiryReminderSweep } from './enquiry-reminder.sweep.js';

describe('EnquiryReminderRunner', () => {
  it('runs the follow-up sweep once on a day, in the morning, and not at night', async () => {
    const run = vi.fn<EnquiryReminderSweep['run']>().mockResolvedValue(1);
    const clock = new FixedClock('2026-06-10T04:00:00.000Z');
    const runner = new EnquiryReminderRunner({ run } as unknown as EnquiryReminderSweep, clock);
    await runner.tick();
    await runner.tick();
    expect(run).toHaveBeenCalledTimes(1);
    const night = new EnquiryReminderRunner({ run } as unknown as EnquiryReminderSweep, clock);
    clock.set('2026-06-10T15:30:00.000Z');
    await night.tick();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
