import { FixedClock } from '../../common/time/clock.js';
import type { DatabaseService } from '../database/index.js';
import type { BackgroundMailer, GrantDirectory } from '../identity/index.js';
import type { JobQueue } from '../jobs/index.js';
import { DeletionStatus, type DeletionRow, type SocietyDeletionRecords } from '../tenancy/index.js';
import { SocietyDeletionRunner } from './society-deletion.runner.js';

const due = { id: 'society-1', scheduledBy: 'sa-1' };
const society = (changes: Partial<DeletionRow> = {}) =>
  ({
    id: 'society-1',
    name: 'Sunrise Trust',
    deletion_status: DeletionStatus.Scheduled,
    deletion_due_at: new Date('2026-06-05T21:00:00Z'),
    ...changes,
  }) as DeletionRow;

function build(
  options: {
    due?: (typeof due)[];
    toRemind?: { id: string }[];
    row?: DeletionRow | undefined;
    queued?: boolean;
    claimed?: boolean;
  } = {},
) {
  const records = {
    due: vi.fn<SocietyDeletionRecords['due']>().mockResolvedValue(options.due ?? []),
    toRemind: vi.fn<SocietyDeletionRecords['toRemind']>().mockResolvedValue(options.toRemind ?? []),
    find: vi
      .fn<SocietyDeletionRecords['find']>()
      .mockResolvedValue('row' in options ? options.row : society()),
    markReminded: vi
      .fn<SocietyDeletionRecords['markReminded']>()
      .mockResolvedValue(options.claimed ?? true),
  };
  const queue = {
    openOrRecent: vi.fn<JobQueue['openOrRecent']>().mockResolvedValue(options.queued ?? false),
    enqueue: vi.fn<JobQueue['enqueue']>(),
  };
  const grants = {
    ownerEmails: vi.fn<GrantDirectory['ownerEmails']>().mockResolvedValue(['one@owner.test']),
  };
  const mailer = { send: vi.fn<BackgroundMailer['send']>() };
  const database = {
    transaction: vi.fn<(tenant: unknown, work: (tx: object) => unknown) => unknown>(
      (_tenant, work) => work({}),
    ),
  };
  const runner = new SocietyDeletionRunner(
    database as unknown as DatabaseService,
    records as unknown as SocietyDeletionRecords,
    queue as unknown as JobQueue,
    grants as unknown as GrantDirectory,
    mailer as unknown as BackgroundMailer,
    new FixedClock(),
  );
  return { runner, records, queue, mailer, database };
}

describe('SocietyDeletionRunner', () => {
  it('queues the purge of a due Society for who scheduled it, under its lock', async () => {
    const { runner, records, queue, database } = build({ due: [due] });
    await runner.tick();
    expect(records.find).toHaveBeenCalledWith({}, 'society-1', true);
    expect(queue.openOrRecent).toHaveBeenCalledWith(
      {},
      'society-1',
      'society.purge',
      new Date('2026-06-01T03:30:00.000Z'),
    );
    expect(queue.enqueue).toHaveBeenCalledWith(
      {},
      {
        kind: 'society.purge',
        societyId: 'society-1',
        institutionId: null,
        startedBy: 'sa-1',
        payload: {},
      },
    );
    expect(database.transaction).toHaveBeenCalledWith(
      { roleCode: 1, personId: 'sa-1', societyId: 'society-1' },
      expect.any(Function),
    );
  });

  it.each([
    ['has a job open or made within the hour', { queued: true }],
    ['was cancelled since it was listed', { row: society({ deletion_status: 0 }) }],
    ['is gone', { row: undefined }],
  ])('queues nothing for a Society that %s', async (_case, options) => {
    const { runner, queue } = build({ due: [due], ...options });
    await runner.tick();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('reminds the Owners of a deletion within the week, once it has marked that it did', async () => {
    const { runner, records, mailer } = build({ toRemind: [{ id: 'society-1' }] });
    await runner.tick();
    expect(records.toRemind).toHaveBeenCalledWith({}, new Date('2026-06-08T04:30:00.000Z'));
    expect(records.markReminded).toHaveBeenCalledWith(
      {},
      'society-1',
      new Date('2026-06-01T04:30:00.000Z'),
    );
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'one@owner.test',
        template: 'society-deletion-reminder',
        subject: 'Reminder: the data of Sunrise Trust will be deleted on 6 Jun 2026',
      }),
    );
  });

  it('sends no reminder another worker has sent', async () => {
    const { runner, mailer } = build({ toRemind: [{ id: 'society-1' }], claimed: false });
    await runner.tick();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('looks again every ten minutes until it is stopped, whatever one look throws', async () => {
    vi.useFakeTimers();
    try {
      const { runner, records } = build();
      records.due.mockRejectedValueOnce(new Error('database away'));
      const stop = new AbortController();
      const running = runner.runUntil(stop.signal);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(records.due).toHaveBeenCalledTimes(2);
      stop.abort();
      await running;
    } finally {
      vi.useRealTimers();
    }
  });
});
