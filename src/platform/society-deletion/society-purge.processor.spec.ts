import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../audit/index.js';
import type { DatabaseService } from '../database/index.js';
import type { ExportRegistry, PurgeRule } from '../exports/index.js';
import type { ObjectStorage } from '../files/index.js';
import type { BackgroundMailer, GrantDirectory, PersonDirectory } from '../identity/index.js';
import type { ClaimedJob, JobLease, JobRegistry } from '../jobs/index.js';
import { DeletionStatus, type DeletionRow, type SocietyDeletionRecords } from '../tenancy/index.js';
import type { SocietyDeletionRepository } from './society-deletion.repository.js';
import { PURGE_ACCOUNT_BATCH, PURGE_ROW_BATCH } from './society-deletion.rules.js';
import { SocietyPurgeProcessor } from './society-purge.processor.js';

/** The order of a purge's steps and how it goes on after a stop; what the functions delete is the integration test's. */
const job: ClaimedJob = {
  id: 'job-1',
  kind: 'society.purge',
  societyId: 'society-1',
  institutionId: null,
  startedBy: 'sa-1',
  payload: {},
  attempts: 1,
};
const society = (changes: Partial<DeletionRow> = {}): DeletionRow => ({
  id: 'society-1',
  name: 'Sunrise Trust',
  status: 0,
  version: 4,
  deletion_status: DeletionStatus.Deleting,
  deletion_due_at: new Date('2026-05-31T21:00:00Z'),
  deletion_scheduled_at: new Date('2026-05-01T04:30:00Z'),
  deletion_scheduled_by: 'sa-1',
  purge_started_at: new Date('2026-06-01T04:00:00Z'),
  purge_steps_done: 0,
  purge_counts: { students: 3, objects: 2, accounts: 5 },
  deletion_notice_emails: ['one@owner.test'],
  deleted_at: null,
  ...changes,
});

function build(row: DeletionRow | undefined = society()) {
  const calls: string[] = [];
  const note = (name: string) => () => {
    calls.push(name);
    return Promise.resolve();
  };
  const records = {
    find: vi.fn<SocietyDeletionRecords['find']>().mockResolvedValue(row),
    start: vi.fn<SocietyDeletionRecords['start']>(),
    institutions: vi
      .fn<SocietyDeletionRecords['institutions']>()
      .mockResolvedValue([{ id: 'institution-1', code: 'A1', name: 'North School' }]),
    count: vi.fn<SocietyDeletionRecords['count']>(),
    stepsDone: vi.fn<SocietyDeletionRecords['stepsDone']>(async (_tx, _id, done) => {
      calls.push(`done:${done.toString()}`);
    }),
    clearProfiles: vi.fn<SocietyDeletionRecords['clearProfiles']>(note('profiles')),
    finish: vi.fn<SocietyDeletionRecords['finish']>(note('finish')),
  };
  const purge = {
    files: vi
      .fn<SocietyDeletionRepository['files']>()
      .mockResolvedValueOnce([
        { id: 'file-1', objectKey: 'a/1' },
        { id: 'file-2', objectKey: 'public/a/2' },
      ])
      .mockResolvedValue([]),
    settleFiles: vi.fn<SocietyDeletionRepository['settleFiles']>().mockResolvedValue(2),
    purgeAccountLog: vi.fn<SocietyDeletionRepository['purgeAccountLog']>().mockResolvedValue(0),
    purgeAccounts: vi
      .fn<SocietyDeletionRepository['purgeAccounts']>()
      .mockResolvedValue({ accounts: 5 }),
    references: vi
      .fn<SocietyDeletionRepository['references']>()
      .mockResolvedValue([{ child: 'students', parent: 'classes' }]),
    purgeRows: vi.fn<SocietyDeletionRepository['purgeRows']>(async (_tx, _id, table) => {
      calls.push(`rows:${table}`);
      return 1;
    }),
    purgeAudit: vi.fn<SocietyDeletionRepository['purgeAudit']>().mockResolvedValue(1),
  };
  const tables = {
    purgeRules: () =>
      new Map<string, PurgeRule>([
        ['classes', 'delete'],
        ['students', 'delete'],
        ['platform_dues', 'keep'],
        ['audit_logs', 'trim'],
      ]),
  };
  const storage = {
    store: vi.fn<ObjectStorage['store']>(note('record')),
    remove: vi.fn<ObjectStorage['remove']>(),
  };
  const grants = {
    ownerEmails: vi.fn<GrantDirectory['ownerEmails']>().mockResolvedValue(['one@owner.test']),
  };
  const people = {
    describe: vi
      .fn<PersonDirectory['describe']>()
      .mockResolvedValue(new Map([['sa-1', { displayName: 'Super Admin' }]] as never)),
  };
  const audit = { record: vi.fn<AuditService['record']>() };
  const mailer = { send: vi.fn<BackgroundMailer['send']>() };
  const registry = { register: vi.fn<JobRegistry['register']>() };
  const lease = { keep: vi.fn<JobLease['keep']>() };
  const database = {
    transaction: vi.fn<(tenant: unknown, work: (tx: object) => unknown) => unknown>(
      (_tenant, work) => work({}),
    ),
  };
  const processor = new SocietyPurgeProcessor(
    database as unknown as DatabaseService,
    records as unknown as SocietyDeletionRecords,
    purge as unknown as SocietyDeletionRepository,
    tables as unknown as ExportRegistry,
    storage as unknown as ObjectStorage,
    grants as unknown as GrantDirectory,
    people as unknown as PersonDirectory,
    audit as unknown as AuditService,
    mailer as unknown as BackgroundMailer,
    registry as unknown as JobRegistry,
    new FixedClock(),
  );
  const run = (claimed: ClaimedJob = job) => processor.run(claimed, lease as unknown as JobLease);
  return { processor, run, calls, records, purge, storage, audit, mailer, registry, lease };
}

describe('SocietyPurgeProcessor', () => {
  it('registers for the purge job', () => {
    const { processor, registry } = build();
    processor.onModuleInit();
    expect(registry.register).toHaveBeenCalledWith(processor);
  });

  it('runs the steps in order, records each, and deletes children before parents', async () => {
    const { run, calls, storage, purge } = build();
    await run();
    expect(calls).toEqual([
      'record',
      'done:1',
      'done:2',
      'done:3',
      'profiles',
      'rows:students',
      'rows:classes',
      'done:4',
      'done:5',
      'finish',
      'done:6',
    ]);
    expect(storage.remove.mock.calls).toEqual([['a/1'], ['public/a/2']]);
    expect(purge.settleFiles).toHaveBeenCalledWith({}, 'society-1', ['file-1', 'file-2']);
    expect(JSON.parse(storage.store.mock.calls[0]![1].toString())).toEqual({
      societyId: 'society-1',
      institutionIds: ['institution-1'],
      scheduledBy: 'sa-1',
      scheduledAt: '2026-05-01T04:30:00.000Z',
      startedAt: '2026-06-01T04:00:00.000Z',
    });
    expect(storage.store.mock.calls[0]![0]).toBe('_purges/society-1.json');
  });

  it('writes one audit entry with the counts, then tells the Owners', async () => {
    const { run, audit, mailer } = build();
    await run();
    expect(audit.record).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        action: 'society.purge',
        entityId: 'society-1',
        actor: { userId: 'sa-1', roleCode: 1, displayName: 'Super Admin' },
        after: {
          deletion_status: 3,
          filesRemoved: 2,
          accountsAnonymised: 5,
          rows: { students: 3 },
        },
      }),
    );
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'one@owner.test', template: 'society-deletion-done' }),
    );
  });

  it('goes on from the step it stopped in', async () => {
    const { run, calls, storage, purge } = build(society({ purge_steps_done: 4 }));
    await run();
    expect(calls).toEqual(['done:5', 'finish', 'done:6']);
    expect(storage.remove).not.toHaveBeenCalled();
    expect(purge.purgeRows).not.toHaveBeenCalled();
    expect(purge.purgeAudit).toHaveBeenCalledOnce();
  });

  it('repeats a batch until one comes back short, renewing the lease', async () => {
    const { run, purge, lease, records } = build(society({ purge_steps_done: 4 }));
    purge.purgeAudit.mockResolvedValueOnce(PURGE_ROW_BATCH).mockResolvedValue(7);
    await run();
    expect(purge.purgeAudit).toHaveBeenCalledTimes(2);
    expect(records.count.mock.calls.map(([, , what, n]) => [what, n])).toEqual([
      ['audit_logs', PURGE_ROW_BATCH],
      ['audit_logs', 7],
    ]);
    expect(lease.keep.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('ends the accounts batch by batch, each batch’s audit entries first', async () => {
    const { run, purge, records, calls } = build(society({ purge_steps_done: 2 }));
    const order: string[] = [];
    purge.purgeAccountLog
      .mockImplementationOnce(async () => {
        order.push('log');
        return PURGE_ROW_BATCH;
      })
      .mockImplementation(async () => {
        order.push('log');
        return 3;
      });
    purge.purgeAccounts
      .mockImplementationOnce(async () => {
        order.push('accounts');
        return { accounts: PURGE_ACCOUNT_BATCH, inbox_items: 9 };
      })
      .mockImplementation(async () => {
        order.push('accounts');
        return { accounts: 2, inbox_items: 1 };
      });
    await run();
    // A full batch of entries is followed by another, and a full batch of accounts by the next accounts.
    expect(order).toEqual(['log', 'log', 'accounts', 'log', 'accounts']);
    expect(purge.purgeAccountLog).toHaveBeenCalledWith(
      {},
      'society-1',
      PURGE_ACCOUNT_BATCH,
      PURGE_ROW_BATCH,
    );
    const counted = (table: string) =>
      records.count.mock.calls.filter(([, , what]) => what === table).map(([, , , n]) => n);
    expect(counted('accounts')).toEqual([PURGE_ACCOUNT_BATCH, 2]);
    // The rows that went with the accounts are counted by table, beside those the later steps remove.
    expect(counted('inbox_items')).toEqual([9, 1]);
    expect(calls).toContain('done:3');
  });

  it('starts a due deletion, keeping the Owners’ addresses for the last mail', async () => {
    const due = society({ deletion_status: DeletionStatus.Scheduled });
    const { run, records } = build(due);
    records.find.mockResolvedValueOnce(due).mockResolvedValue(society());
    await run();
    expect(records.start).toHaveBeenCalledWith(
      {},
      'society-1',
      new Date('2026-06-01T04:30:00.000Z'),
      ['one@owner.test'],
    );
  });

  it.each([
    ['was cancelled', society({ deletion_status: DeletionStatus.None, deletion_due_at: null })],
    ['is done', society({ deletion_status: DeletionStatus.Deleted })],
    [
      'is not yet due',
      society({
        deletion_status: DeletionStatus.Scheduled,
        deletion_due_at: new Date('2026-06-02T00:00:00Z'),
      }),
    ],
    ['is gone', undefined],
  ])('does nothing for a deletion that %s', async (_case, row) => {
    const { run, calls, records } = build(row);
    records.find.mockResolvedValue(row);
    await run();
    expect(records.start).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('writes no entry and sends no mail when another worker finished it meanwhile', async () => {
    const at = society({ purge_steps_done: 5 });
    const { run, records, audit, mailer } = build(at);
    records.find
      .mockResolvedValueOnce(at)
      .mockResolvedValue(society({ deletion_status: DeletionStatus.Deleted }));
    await run();
    expect(records.finish).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('refuses a job nobody started', async () => {
    const { run } = build();
    await expect(run({ ...job, startedBy: null })).rejects.toThrow(/scheduled/);
  });

  it('leaves the Society Deleting when a job is given up, for the next one', async () => {
    const { processor, records } = build();
    await expect(processor.fail(job, 'Error')).resolves.toBeUndefined();
    expect(records.finish).not.toHaveBeenCalled();
  });
});
