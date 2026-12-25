import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { AppException } from '../../common/http/app-exception.js';
import type { AuditService } from '../audit/index.js';
import type { DatabaseService } from '../database/index.js';
import { FilePurpose, type FileDirectory } from '../files/index.js';
import type { IdempotencyService } from '../idempotency/index.js';
import type { JobQueue } from '../jobs/index.js';
import type {
  InstitutionDirectory,
  InstitutionRef,
  SocietyDeletionRecords,
} from '../tenancy/index.js';
import type { ExportRunRow, ExportsRepository } from './exports.repository.js';
import { INSTITUTION_EXPORT_JOB, RunStatus } from './exports.rules.js';
import { ExportsService } from './exports.service.js';

const principal: Principal = {
  personId: 'sa-1',
  displayName: 'Super Admin',
  sessionId: 'session-1',
  roleCode: RoleCode.SuperAdmin,
  societyId: null,
  clientType: 'console',
  viaSupportAccess: false,
};
const institution: InstitutionRef = {
  id: 'institution-1',
  societyId: 'society-1',
  name: 'Green Valley School',
  code: 'GVS',
  active: false,
};
const REASON = 'Court order 12 of 2026 asks for the records';
const run = (changes: Partial<ExportRunRow> = {}) =>
  ({
    id: 'run-1',
    society_id: 'society-1',
    institution_id: 'institution-1',
    run_status: RunStatus.Completed,
    includes_sensitive: false,
    file_id: 'file-1',
    tables: [{ name: 'students', rows: 2 }],
    error_code: null,
    created_at: new Date('2026-12-23T04:00:00.000Z'),
    started_at: new Date('2026-12-23T04:00:01.000Z'),
    finished_at: new Date('2026-12-23T04:00:05.000Z'),
    ...changes,
  }) as ExportRunRow;
const duplicateOn = (constraint: string) =>
  Object.assign(new Error('duplicate'), { code: '23505', constraint });

async function refusal(work: Promise<unknown>): Promise<AppException> {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof AppException)) throw new Error('expected an AppException');
  return error;
}

function build(
  options: {
    school?: InstitutionRef | null;
    found?: ExportRunRow | null;
    purging?: boolean;
  } = {},
) {
  const school = options.school === undefined ? institution : options.school;
  const found = options.found === undefined ? run() : options.found;
  const runs = {
    find: vi.fn<ExportsRepository['find']>().mockResolvedValue(found ?? undefined),
    listOf: vi.fn<ExportsRepository['listOf']>().mockResolvedValue({ rows: [run()], total: 1 }),
    insert: vi.fn<ExportsRepository['insert']>(),
  };
  const institutions = {
    find: vi.fn<InstitutionDirectory['find']>().mockResolvedValue(school ?? undefined),
  };
  const files = {
    linkTo: vi
      .fn<FileDirectory['linkTo']>()
      .mockResolvedValue({ url: 'https://files.test/x', expiresAt: null }),
  };
  const queue = { enqueue: vi.fn<JobQueue['enqueue']>() };
  const audit = { record: vi.fn<AuditService['record']>() };
  const deletions = {
    holdBeforePurge: vi
      .fn<SocietyDeletionRecords['holdBeforePurge']>()
      .mockResolvedValue(!options.purging),
  };
  const database = {
    transaction: vi.fn<(tenant: unknown, work: (tx: object) => unknown) => unknown>(
      (_tenant, work) => work({}),
    ),
  };
  const idempotency = {
    run: vi.fn<
      (request: unknown, work: (tx: object) => Promise<{ result: unknown }>) => Promise<unknown>
    >(async (_request, work) => (await work({})).result),
  };
  const service = new ExportsService(
    database as unknown as DatabaseService,
    runs as unknown as ExportsRepository,
    institutions as unknown as InstitutionDirectory,
    files as unknown as FileDirectory,
    idempotency as unknown as IdempotencyService,
    queue as unknown as JobQueue,
    audit as unknown as AuditService,
    deletions as unknown as SocietyDeletionRecords,
  );
  return { service, runs, files, queue, audit, idempotency };
}

describe('ExportsService.start (PLT-38)', () => {
  it('records the run, queues the job and audits the start, answering 202 with where to poll', async () => {
    const { service, runs, queue, audit, idempotency } = build();
    const answer = await service.start(principal, 'institution-1', 'key-1', {});

    const id = runs.insert.mock.calls[0]?.[1].id;
    expect(runs.insert).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        society_id: 'society-1',
        institution_id: 'institution-1',
        created_by: 'sa-1',
        export_type: 4,
        includes_sensitive: false,
        reason: null,
      }),
    );
    expect(queue.enqueue).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ kind: INSTITUTION_EXPORT_JOB, payload: { exportRunId: id } }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        action: 'exports.start',
        entityId: id,
        reason: undefined,
        after: { includesSensitive: false },
      }),
    );
    expect(idempotency.run).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'key-1', operation: 'exports.start' }),
      expect.any(Function),
    );
    expect(answer).toMatchObject({
      data: { exportId: id, runStatus: RunStatus.Queued },
      options: {
        status: 202,
        headers: { Location: `/v1/platform/exports/${id}`, 'Retry-After': '2' },
      },
    });
  });

  it('keeps and audits the reason of a legal export', async () => {
    const { service, runs, audit } = build();
    await service.start(principal, 'institution-1', 'key-1', {
      includesSensitive: true,
      reason: REASON,
    });
    expect(runs.insert).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ includes_sensitive: true, reason: REASON }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ reason: REASON, after: { includesSensitive: true } }),
    );
  });

  it('answers 409 EXPORT_ALREADY_RUNNING while another run of the Institution is open', async () => {
    const { service, runs, queue } = build();
    runs.insert.mockRejectedValue(duplicateOn('uq_export_runs_running'));
    const error = await refusal(service.start(principal, 'institution-1', 'key-1', {}));
    expect(error.code).toBe('EXPORT_ALREADY_RUNNING');
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('answers 409 INVALID_STATE once the Society is being deleted, and queues nothing', async () => {
    const { service, runs, queue } = build({ purging: true });
    const error = await refusal(service.start(principal, 'institution-1', 'key-1', {}));
    expect(error.code).toBe('INVALID_STATE');
    expect(runs.insert).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('passes on any other failure of the insert', async () => {
    const { service, runs } = build();
    const lost = new Error('connection lost');
    runs.insert.mockRejectedValue(lost);
    await expect(service.start(principal, 'institution-1', 'key-1', {})).rejects.toBe(lost);
  });

  it('answers 404 for an Institution that does not exist, before anything is written', async () => {
    const { service, idempotency } = build({ school: null });
    const error = await refusal(service.start(principal, 'missing', 'key-1', {}));
    expect(error.status).toBe(404);
    expect(idempotency.run).not.toHaveBeenCalled();
  });
});

describe('ExportsService.get (PLT-50) and list (PLT-51)', () => {
  it('shows a run as the operation resource', async () => {
    const { service } = build();
    expect(await service.get(principal, 'run-1')).toMatchObject({
      id: 'run-1',
      kind: 'export',
      runStatus: RunStatus.Completed,
      result: { fileId: 'file-1', tables: [{ name: 'students', rows: 2 }] },
      error: null,
    });
  });

  it('answers 404 for a run that does not exist', async () => {
    const { service } = build({ found: null });
    expect((await refusal(service.get(principal, 'missing'))).status).toBe(404);
  });

  it('lists the runs of the Institution as a page', async () => {
    const { service, runs } = build();
    const answer = await service.list(principal, 'institution-1', { page: 2, limit: 20 });
    expect(runs.listOf).toHaveBeenCalledWith({}, 'institution-1', { limit: 20, offset: 20 });
    expect(answer).toMatchObject({
      data: [{ id: 'run-1' }],
      options: { meta: { page: 2, limit: 20, totalItems: 1 } },
    });
  });

  it('answers 404 for the list of an Institution that does not exist', async () => {
    const { service, runs } = build({ school: null });
    const error = await refusal(service.list(principal, 'missing', { page: 1, limit: 20 }));
    expect(error.status).toBe(404);
    expect(runs.listOf).not.toHaveBeenCalled();
  });
});

describe('ExportsService.download (PLT-52)', () => {
  it('audits the download, then hands out the link to the ZIP', async () => {
    const { service, audit, files } = build();
    expect(await service.download(principal, 'run-1')).toEqual({
      url: 'https://files.test/x',
      expiresAt: null,
    });
    expect(audit.record).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ action: 'exports.download', entityId: 'run-1' }),
    );
    expect(files.linkTo).toHaveBeenCalledWith({}, 'file-1', FilePurpose.ExportCsv);
  });

  it.each([
    ['queued', run({ run_status: RunStatus.Queued, file_id: null })],
    ['running', run({ run_status: RunStatus.Running, file_id: null })],
    ['failed', run({ run_status: RunStatus.Failed, file_id: null, error_code: 'EXPORT_FAILED' })],
  ])('answers 409 EXPORT_NOT_READY for a run that is %s', async (_name, found) => {
    const { service, audit } = build({ found });
    expect((await refusal(service.download(principal, 'run-1'))).code).toBe('EXPORT_NOT_READY');
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('answers 404 for a run that does not exist, or whose file has gone', async () => {
    expect((await refusal(build({ found: null }).service.download(principal, 'x'))).status).toBe(
      404,
    );
    const gone = build();
    gone.files.linkTo.mockResolvedValue(null);
    expect((await refusal(gone.service.download(principal, 'run-1'))).status).toBe(404);
  });
});
