import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { AppException } from '../../common/http/app-exception.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../audit/index.js';
import type { DatabaseService } from '../database/index.js';
import type { ExportsService } from '../exports/index.js';
import type {
  BackgroundMailer,
  GrantDirectory,
  MfaService,
  PersonDirectory,
} from '../identity/index.js';
import { DeletionStatus, type DeletionRow, type SocietyDeletionRecords } from '../tenancy/index.js';
import type { SocietyDeletionRepository } from './society-deletion.repository.js';
import { SocietyDeletionService } from './society-deletion.service.js';

/** The rules of PLT-61 to PLT-64 with the database replaced; the SQL and the purge are covered by the integration test. */
const principal: Principal = {
  personId: 'sa-1',
  displayName: 'Super Admin',
  sessionId: 'session-1',
  roleCode: RoleCode.SuperAdmin,
  societyId: null,
  clientType: 'console',
  viaSupportAccess: false,
};
const institutions = [
  { id: 'institution-1', code: 'A1', name: 'North School' },
  { id: 'institution-2', code: 'A2', name: 'South School' },
];
const deactivated = (changes: Partial<DeletionRow> = {}): DeletionRow => ({
  id: 'society-1',
  name: 'Sunrise Trust',
  status: 0,
  version: 3,
  deletion_status: DeletionStatus.None,
  deletion_due_at: null,
  deletion_scheduled_at: null,
  deletion_scheduled_by: null,
  purge_started_at: null,
  purge_steps_done: 0,
  purge_counts: {},
  deletion_notice_emails: null,
  deleted_at: null,
  ...changes,
});
const scheduled = deactivated({
  deletion_status: DeletionStatus.Scheduled,
  deletion_due_at: new Date('2026-06-30T21:00:00Z'),
  deletion_scheduled_at: new Date('2026-06-01T04:30:00Z'),
  deletion_scheduled_by: 'sa-1',
});
const body = { confirmName: 'sunrise trust', totpCode: '048213', version: 3 };

async function refusal(work: Promise<unknown>): Promise<AppException> {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof AppException)) throw new Error('expected an AppException');
  return error;
}

function build(options: { society?: DeletionRow | null; exported?: string[] } = {}) {
  const society = options.society === undefined ? deactivated() : options.society;
  const records = {
    find: vi.fn<SocietyDeletionRecords['find']>().mockResolvedValue(society ?? undefined),
    institutions: vi.fn<SocietyDeletionRecords['institutions']>().mockResolvedValue(institutions),
    schedule: vi.fn<SocietyDeletionRecords['schedule']>(),
    cancel: vi.fn<SocietyDeletionRecords['cancel']>(),
  };
  const purge = {
    accounts: vi.fn<SocietyDeletionRepository['accounts']>().mockResolvedValue([
      { userId: 'gone-1', keptReason: null },
      { userId: 'gone-2', keptReason: null },
      { userId: 'parent', keptReason: 'other_society' },
    ]),
    contents: vi
      .fn<SocietyDeletionRepository['contents']>()
      .mockResolvedValue(
        new Map(
          institutions.map(({ id }) => [
            id,
            { students: 2, staff: 1, guardians: 2, files: 4, fileBytes: 900 },
          ]),
        ),
      ),
  };
  const exports = {
    latestCompleted: vi
      .fn<ExportsService['latestCompleted']>()
      .mockResolvedValue(
        new Map(
          (options.exported ?? []).map((id) => [
            id,
            { id: `export-of-${id}`, at: new Date('2026-05-30T10:00:00Z') },
          ]),
        ),
      ),
  };
  const people = {
    describe: vi.fn<PersonDirectory['describe']>().mockResolvedValue(
      new Map([
        ['parent', { id: 'parent', displayName: 'Ravi Shetty' }],
        ['sa-1', { id: 'sa-1', displayName: 'Super Admin' }],
      ] as never),
    ),
  };
  const grants = {
    ownerEmails: vi
      .fn<GrantDirectory['ownerEmails']>()
      .mockResolvedValue(['one@owner.test', 'two@owner.test']),
  };
  const mfa = { confirm: vi.fn<MfaService['confirm']>() };
  const audit = { record: vi.fn<AuditService['record']>() };
  const mailer = { send: vi.fn<BackgroundMailer['send']>() };
  const database = {
    transaction: vi.fn<(tenant: unknown, work: (tx: object) => unknown) => unknown>(
      (_tenant, work) => work({}),
    ),
  };
  const service = new SocietyDeletionService(
    database as unknown as DatabaseService,
    records as unknown as SocietyDeletionRecords,
    purge as unknown as SocietyDeletionRepository,
    exports as unknown as ExportsService,
    people as unknown as PersonDirectory,
    grants as unknown as GrantDirectory,
    mfa as unknown as MfaService,
    audit as unknown as AuditService,
    mailer as unknown as BackgroundMailer,
    new FixedClock(),
  );
  return { service, records, mfa, audit, mailer };
}

const mailed = (mailer: ReturnType<typeof build>['mailer']) =>
  mailer.send.mock.calls.map(([message]) => [message.to, message.template]);

describe('SocietyDeletionService.preview (PLT-61)', () => {
  it('counts each Institution with its latest export, and names who keeps their login', async () => {
    const { service } = build({ exported: ['institution-1'] });
    expect(await service.preview(principal, 'society-1')).toEqual({
      institutions: [
        {
          ...institutions[0],
          students: 2,
          staff: 1,
          guardians: 2,
          files: 4,
          fileBytes: 900,
          latestExport: {
            id: 'export-of-institution-1',
            finishedAt: '2026-05-30T10:00:00.000Z',
          },
        },
        expect.objectContaining({ id: 'institution-2', latestExport: null }),
      ],
      peopleRemoved: 2,
      peopleKept: [{ id: 'parent', displayName: 'Ravi Shetty', reason: 'other_society' }],
    });
  });

  it.each([
    ['active', deactivated({ status: 1 })],
    ['already scheduled', scheduled],
  ])('answers 409 while the Society is %s', async (_state, society) => {
    const { service } = build({ society });
    expect((await refusal(service.preview(principal, 'society-1'))).code).toBe('INVALID_STATE');
  });

  it('answers 404 for no such Society', async () => {
    const { service } = build({ society: null });
    expect((await refusal(service.preview(principal, 'society-1'))).status).toBe(404);
  });
});

describe('SocietyDeletionService.schedule (PLT-62)', () => {
  const reason = { institutionId: 'institution-2', reason: 'Closed before it opened' };
  const all = { ...body, skippedExports: [reason] };

  it('schedules 30 days out, audits what was skipped and why, and tells the Owners', async () => {
    const { service, records, mfa, audit, mailer } = build({ exported: ['institution-1'] });
    expect(await service.schedule(principal, 'society-1', all)).toEqual({
      id: 'society-1',
      deletionStatus: 1,
      deletionDueAt: '2026-06-30T21:00:00.000Z',
    });
    expect(mfa.confirm).toHaveBeenCalledWith('sa-1', '048213');
    expect(records.schedule).toHaveBeenCalledWith({}, 'society-1', {
      at: new Date('2026-06-01T04:30:00.000Z'),
      dueAt: new Date('2026-06-30T21:00:00.000Z'),
      by: 'sa-1',
    });
    expect(audit.record).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        action: 'society.deletion_schedule',
        entityId: 'society-1',
        after: {
          deletion_status: 1,
          deletion_due_at: '2026-06-30T21:00:00.000Z',
          skippedExports: [{ ...reason, name: 'South School' }],
        },
      }),
    );
    expect(mailed(mailer)).toEqual([
      ['one@owner.test', 'society-deletion-scheduled'],
      ['two@owner.test', 'society-deletion-scheduled'],
    ]);
    expect(mailer.send.mock.calls[0]![0].subject).toBe(
      'The data of Sunrise Trust will be deleted on 1 Jul 2026',
    );
  });

  it.each([
    ['another version', deactivated({ version: 4 }), all, 'VERSION_CONFLICT'],
    ['an active Society', deactivated({ status: 1 }), all, 'INVALID_STATE'],
    ['one already scheduled', scheduled, all, 'INVALID_STATE'],
    ['another name', deactivated(), { ...all, confirmName: 'Sunset' }, 'CONFIRMATION_MISMATCH'],
    ['an Institution with no export and no reason', deactivated(), body, 'EXPORT_MISSING'],
    [
      'an Institution of another Society',
      deactivated(),
      { ...all, skippedExports: [{ institutionId: 'elsewhere', reason: 'r' }] },
      'VALIDATION_FAILED',
    ],
  ])('refuses %s without asking for the code', async (_case, society, given, code) => {
    const { service, records, mfa, mailer } = build({ society, exported: ['institution-1'] });
    expect((await refusal(service.schedule(principal, 'society-1', given))).code).toBe(code);
    expect(mfa.confirm).not.toHaveBeenCalled();
    expect(records.schedule).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('names the Institutions that have neither', async () => {
    const { service } = build();
    const error = await refusal(service.schedule(principal, 'society-1', body));
    expect(error.options.details).toEqual({
      institutions: [
        { id: 'institution-1', name: 'North School' },
        { id: 'institution-2', name: 'South School' },
      ],
    });
  });

  it('schedules nothing when the code is wrong', async () => {
    const { service, records, mfa, mailer } = build({ exported: ['institution-1'] });
    mfa.confirm.mockRejectedValue(new Error('MFA_INVALID'));
    await expect(service.schedule(principal, 'society-1', all)).rejects.toThrow('MFA_INVALID');
    expect(records.schedule).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('looks again under the lock, in case the Society changed while the code was checked', async () => {
    const { service, records } = build({ exported: ['institution-1'] });
    records.find
      .mockResolvedValueOnce(deactivated())
      .mockResolvedValueOnce(deactivated({ status: 1 }));
    expect((await refusal(service.schedule(principal, 'society-1', all))).code).toBe(
      'INVALID_STATE',
    );
    expect(records.schedule).not.toHaveBeenCalled();
    expect(records.find).toHaveBeenLastCalledWith({}, 'society-1', true);
  });
});

describe('SocietyDeletionService.cancel (PLT-63)', () => {
  it('calls off a scheduled deletion, audits it and tells the Owners', async () => {
    const { service, records, audit, mailer } = build({ society: scheduled });
    expect(await service.cancel(principal, 'society-1')).toEqual({
      id: 'society-1',
      deletionStatus: 0,
    });
    expect(records.cancel).toHaveBeenCalledWith({}, 'society-1', 'sa-1');
    expect(audit.record).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        action: 'society.deletion_cancel',
        before: { deletion_status: 1, deletion_due_at: '2026-06-30T21:00:00.000Z' },
        after: { deletion_status: 0, deletion_due_at: null },
      }),
    );
    expect(mailed(mailer)).toEqual([
      ['one@owner.test', 'society-deletion-cancelled'],
      ['two@owner.test', 'society-deletion-cancelled'],
    ]);
  });

  it.each([DeletionStatus.None, DeletionStatus.Deleting, DeletionStatus.Deleted])(
    'answers 409 when the deletion status is %s',
    async (deletion_status) => {
      const { service, records } = build({ society: deactivated({ deletion_status }) });
      expect((await refusal(service.cancel(principal, 'society-1'))).code).toBe('INVALID_STATE');
      expect(records.cancel).not.toHaveBeenCalled();
    },
  );
});

describe('SocietyDeletionService.status (PLT-64)', () => {
  it('says who scheduled it and when it is due, with no progress before it starts', async () => {
    const { service } = build({ society: scheduled });
    expect(await service.status(principal, 'society-1')).toEqual({
      deletionStatus: 1,
      deletionDueAt: '2026-06-30T21:00:00.000Z',
      scheduledBy: { id: 'sa-1', displayName: 'Super Admin' },
      scheduledAt: '2026-06-01T04:30:00.000Z',
      startedAt: null,
      deletedAt: null,
      progress: null,
    });
  });

  it('says which step is in hand while it runs', async () => {
    const { service } = build({
      society: { ...scheduled, deletion_status: DeletionStatus.Deleting, purge_steps_done: 3 },
    });
    expect((await service.status(principal, 'society-1')).progress).toEqual({
      step: 'records',
      stepsDone: 3,
      stepsTotal: 6,
    });
  });

  it('says nothing is scheduled for a Society with no deletion', async () => {
    const { service } = build();
    expect(await service.status(principal, 'society-1')).toMatchObject({
      deletionStatus: 0,
      deletionDueAt: null,
      scheduledBy: null,
      progress: null,
    });
  });
});
