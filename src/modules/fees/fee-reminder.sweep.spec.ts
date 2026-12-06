import { Logger } from '@nestjs/common';
import type { Clock } from '../../common/time/clock.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { JobQueue } from '../../platform/jobs/index.js';
import type { FeeReminderRepository } from './fee-reminder.repository.js';
import { FeeReminderSweep } from './fee-reminder.sweep.js';

const tx = {} as Tx;

function build(today: string, institutions = [{ societyId: 's1', institutionId: 'i1' }]) {
  const found = vi.fn<FeeReminderRepository['institutions']>().mockResolvedValue(institutions);
  const transaction = vi.fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>((_t, work) =>
    work(tx),
  );
  const enqueue = vi.fn<JobQueue['enqueue']>().mockResolvedValue('job');
  const sweep = new FeeReminderSweep(
    { institutions: found } as unknown as FeeReminderRepository,
    { transaction } as unknown as DatabaseService,
    { enqueue } as unknown as JobQueue,
    { todayIst: () => today } as unknown as Clock,
  );
  return { sweep, found, transaction, enqueue };
}

describe('FeeReminderSweep', () => {
  it('queues one reminder job for each Institution that has something in the window, under its own settings', async () => {
    const t = build('2026-06-10', [
      { societyId: 's1', institutionId: 'i1' },
      { societyId: 's2', institutionId: 'i2' },
    ]);
    expect(await t.sweep.run()).toBe(2);
    expect(t.found).toHaveBeenCalledWith('2026-06-03', '2026-06-13');
    expect(t.transaction.mock.calls.map(([tenant]) => tenant)).toEqual([
      { societyId: 's1', institutionIds: ['i1'] },
      { societyId: 's2', institutionIds: ['i2'] },
    ]);
    expect(t.enqueue.mock.calls[1]![1]).toEqual({
      kind: 'fees.send_reminders',
      societyId: 's2',
      institutionId: 'i2',
      startedBy: null,
      payload: { day: '2026-06-10', weekly: false },
    });
  });

  it('looks at every overdue instalment on the weekly day, so the admins get the whole count', async () => {
    const t = build('2026-06-08');
    await t.sweep.run();
    expect(t.found).toHaveBeenCalledWith('1970-01-01', '2026-06-11');
    expect(t.enqueue.mock.calls[0]![1].payload).toEqual({ day: '2026-06-08', weekly: true });
  });

  it('goes on with the other Institutions when one cannot be queued', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const t = build('2026-06-10', [
      { societyId: 's1', institutionId: 'i1' },
      { societyId: 's2', institutionId: 'i2' },
    ]);
    t.enqueue.mockRejectedValueOnce(new Error('down'));
    expect(await t.sweep.run()).toBe(1);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it('queues nothing when no Institution has anything to tell', async () => {
    const t = build('2026-06-10', []);
    expect(await t.sweep.run()).toBe(0);
    expect(t.enqueue).not.toHaveBeenCalled();
  });
});
