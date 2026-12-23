import type { Clock } from '../../common/time/clock.js';
import type { DatabaseService } from '../database/index.js';
import { FilePurpose, type FileDirectory } from '../files/index.js';
import type { ClaimedJob, JobLease, JobRegistry } from '../jobs/index.js';
import type { InstitutionDirectory, InstitutionRef } from '../tenancy/index.js';
import type { ExportReader } from './export-reader.js';
import { InstitutionExportProcessor } from './exports.processor.js';
import type { ExportRunRow, ExportsRepository } from './exports.repository.js';
import { EXPORT_FAILED, INSTITUTION_EXPORT_JOB, RunStatus } from './exports.rules.js';

const RUN = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-23T04:30:00.000Z');
const job: ClaimedJob = {
  id: 'job-1',
  kind: INSTITUTION_EXPORT_JOB,
  societyId: 'society-1',
  institutionId: 'institution-1',
  startedBy: 'person-1',
  payload: { exportRunId: RUN },
  attempts: 1,
};
const institution: InstitutionRef = {
  id: 'institution-1',
  societyId: 'society-1',
  name: 'Green Valley School',
  code: 'GVS',
  active: true,
};
// Runs a transaction's or a snapshot's work (always the last argument) on a stand-in transaction.
const inTx = (_tenant: unknown, ...rest: unknown[]) => (rest.at(-1) as (tx: object) => unknown)({});
const run = (changes: Partial<ExportRunRow> = {}) =>
  ({
    id: RUN,
    run_status: RunStatus.Queued,
    includes_sensitive: false,
    ...changes,
  }) as ExportRunRow;

function build(found: ExportRunRow | undefined, school: InstitutionRef | null = institution) {
  const runs = {
    find: vi.fn<ExportsRepository['find']>().mockResolvedValue(found),
    start: vi.fn<ExportsRepository['start']>(),
    complete: vi.fn<ExportsRepository['complete']>(),
    fail: vi.fn<ExportsRepository['fail']>(),
  };
  const reader = {
    read: vi
      .fn<ExportReader['read']>()
      .mockResolvedValue([{ name: 'students', rows: 1, csv: 'id\r\n1\r\n' }]),
  };
  const files = { storeMade: vi.fn<FileDirectory['storeMade']>().mockResolvedValue('file-1') };
  const institutions = {
    find: vi.fn<InstitutionDirectory['find']>().mockResolvedValue(school ?? undefined),
  };
  const registry = { register: vi.fn<JobRegistry['register']>() };
  const database = {
    transaction: vi.fn<typeof inTx>(inTx),
    snapshot: vi.fn<typeof inTx>(inTx),
  };
  const lease: JobLease = { keep: vi.fn<JobLease['keep']>().mockResolvedValue() };
  const processor = new InstitutionExportProcessor(
    database as unknown as DatabaseService,
    runs as unknown as ExportsRepository,
    reader as unknown as ExportReader,
    files as unknown as FileDirectory,
    institutions as unknown as InstitutionDirectory,
    registry as unknown as JobRegistry,
    { now: () => NOW, todayIst: () => '2026-12-23' } as unknown as Clock,
  );
  return { processor, runs, reader, files, database, registry, lease };
}

describe('InstitutionExportProcessor', () => {
  it('registers itself for the export job', () => {
    const { processor, registry } = build(run());
    processor.onModuleInit();
    expect(registry.register).toHaveBeenCalledWith(processor);
  });

  it('reads as the Owner, stores the ZIP as Super Admin and completes the run with its tables', async () => {
    const { processor, runs, reader, files, database, lease } = build(
      run({ includes_sensitive: true }),
    );
    await processor.run(job, lease);

    expect(runs.start).toHaveBeenCalledWith({}, RUN, NOW);
    expect(database.snapshot).toHaveBeenCalledWith(
      expect.objectContaining({ roleCode: 2, societyId: 'society-1' }),
      600_000,
      expect.any(Function),
    );
    expect(reader.read).toHaveBeenCalledWith(
      {},
      { societyId: 'society-1', institutionId: 'institution-1' },
      true,
    );
    expect(lease.keep).toHaveBeenCalled();
    expect(files.storeMade).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        purpose: FilePurpose.ExportCsv,
        token: RUN,
        fileName: 'institution-export-GVS-2026-12-23.zip',
      }),
    );
    expect(runs.complete).toHaveBeenCalledWith(
      {},
      RUN,
      { fileId: 'file-1', tables: [{ name: 'students', rows: 1 }] },
      NOW,
    );
    expect(database.transaction).toHaveBeenLastCalledWith(
      expect.objectContaining({ roleCode: 1, institutionIds: ['institution-1'] }),
      expect.any(Function),
    );
  });

  it.each([
    ['a run that is gone', undefined],
    ['a run that finished already', run({ run_status: RunStatus.Completed })],
    ['a run that failed already', run({ run_status: RunStatus.Failed })],
  ])('does nothing for %s', async (_name, found) => {
    const { processor, runs, reader } = build(found);
    await processor.run(job, { keep: () => Promise.resolve() });
    expect(runs.start).not.toHaveBeenCalled();
    expect(reader.read).not.toHaveBeenCalled();
  });

  it('throws, so the job is tried again, when the Institution is gone', async () => {
    const { processor, files } = build(run(), null);
    await expect(processor.run(job, { keep: () => Promise.resolve() })).rejects.toThrow(
      'The Institution of an export run is gone',
    );
    expect(files.storeMade).not.toHaveBeenCalled();
  });

  it.each([
    ['no run', { ...job, payload: {} }],
    ['a run that is not an ID', { ...job, payload: { exportRunId: 'nope' } }],
    ['no Institution', { ...job, institutionId: null }],
    ['no starter', { ...job, startedBy: null }],
  ])('refuses a job with %s', async (_name, broken) => {
    const { processor, runs } = build(run());
    await expect(processor.run(broken, { keep: () => Promise.resolve() })).rejects.toThrow(
      'An export job needs its run',
    );
    expect(runs.find).not.toHaveBeenCalled();
  });

  it('marks the run Failed with EXPORT_FAILED when the job gives up', async () => {
    const { processor, runs } = build(run());
    await processor.fail(job, 'boom');
    expect(runs.fail).toHaveBeenCalledWith({}, RUN, EXPORT_FAILED, NOW);
  });
});
