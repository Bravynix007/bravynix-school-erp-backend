import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { RoleCode } from '../../common/auth/roles.js';
import { isUuid } from '../../common/ids/ids.js';
import { RequestContext } from '../../common/request-context/request-context.js';
import { Clock } from '../../common/time/clock.js';
import { DatabaseService, type TenantContext } from '../database/index.js';
import { FileDirectory, FilePurpose } from '../files/index.js';
import { JobRegistry, type ClaimedJob, type JobHandler, type JobLease } from '../jobs/index.js';
import { InstitutionDirectory, SocietyDeletionRecords } from '../tenancy/index.js';
import { ExportArchive } from './export-archive.js';
import { ExportReader } from './export-reader.js';
import { ExportsRepository, type ExportRunRow } from './exports.repository.js';
import {
  EXPORT_FAILED,
  EXPORT_STATEMENT_TIMEOUT_MS,
  INSTITUTION_EXPORT_JOB,
  RunStatus,
  exportFileName,
} from './exports.rules.js';

/** The file of the ZIP that says what the export is. */
export const MANIFEST_FILE = 'manifest.json';

interface ExportJob {
  exportRunId: string;
  societyId: string;
  institutionId: string;
  startedBy: string;
}

function jobOf(job: ClaimedJob): ExportJob {
  const { exportRunId } = (job.payload ?? {}) as { exportRunId?: unknown };
  if (!isUuid(exportRunId) || job.institutionId === null || job.startedBy === null) {
    throw new Error(
      'An export job needs its run, an Institution and the Super Admin who started it',
    );
  }
  return {
    exportRunId,
    societyId: job.societyId,
    institutionId: job.institutionId,
    startedBy: job.startedBy,
  };
}

/**
 * The worker side of PLT-38 (API design 16, plan decision 2): reads every table the modules registered for the
 * Institution in one read-only snapshot, writes one CSV per table and a manifest into a ZIP, and stores the ZIP as a
 * private file of purpose 13, kept 7 days. The file and the Completed run are written in one transaction, so a run
 * never points at a file that is not there; a job claimed again finds the file it stored (its key is the run's ID).
 *
 * The run and the file are written as Super Admin, the only role that sees runs. The tables are read with the Owner's
 * reach of the Institution's Society, because several of them (the audit log, admission enquiries, reported chats)
 * let only Owners and Admins read, and the export is everything an Owner of that Institution could see.
 */
@Injectable()
export class InstitutionExportProcessor implements JobHandler, OnModuleInit {
  readonly kind = INSTITUTION_EXPORT_JOB;
  private readonly logger = new Logger(InstitutionExportProcessor.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly runs: ExportsRepository,
    private readonly reader: ExportReader,
    private readonly files: FileDirectory,
    private readonly institutions: InstitutionDirectory,
    private readonly deletions: SocietyDeletionRecords,
    private readonly registry: JobRegistry,
    private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async run(job: ClaimedJob, lease: JobLease): Promise<void> {
    const work = jobOf(job);
    await RequestContext.run(
      {
        requestId: job.id,
        language: 'en',
        personId: work.startedBy,
        roleCode: RoleCode.SuperAdmin,
      },
      async () => {
        const admin = this.adminTenant(work);
        const run = await this.database.transaction(admin, (tx) =>
          this.runs.find(tx, work.exportRunId),
        );
        // A run settled already (the job was claimed again after it finished) or swept has nothing left.
        if (run === undefined || run.run_status > RunStatus.Running) return;
        await this.database.transaction(admin, (tx) =>
          this.runs.start(tx, run.id, this.clock.now()),
        );
        await this.write(run, work, lease);
      },
    );
  }

  async fail(job: ClaimedJob, reason: string): Promise<void> {
    this.logger.error({ jobId: job.id, reason }, 'An export stopped for good');
    const work = jobOf(job);
    await this.database.transaction(this.adminTenant(work), (tx) =>
      this.runs.fail(tx, work.exportRunId, EXPORT_FAILED, this.clock.now()),
    );
  }

  private async write(run: ExportRunRow, work: ExportJob, lease: JobLease): Promise<void> {
    const admin = this.adminTenant(work);
    const institution = await this.database.transaction(admin, (tx) =>
      this.institutions.find(tx, work.institutionId),
    );
    if (!institution) throw new Error('The Institution of an export run is gone');
    const scope = { societyId: work.societyId, institutionId: work.institutionId };
    // The moment the export reads its snapshot; the run finishes once its file is stored.
    const now = this.clock.now();
    const archive = new ExportArchive(now);
    const tables = await this.database.snapshot(
      this.ownerTenant(work),
      EXPORT_STATEMENT_TIMEOUT_MS,
      (tx) => this.reader.write(tx, scope, run.includes_sensitive, archive, () => lease.keep()),
    );
    const manifest = {
      exportId: run.id,
      exportedAt: now.toISOString(),
      institution: { id: institution.id, code: institution.code, name: institution.name },
      societyId: institution.societyId,
      includesSensitive: run.includes_sensitive,
      files: tables.map(({ name, rows }) => ({ file: `${name}.csv`, table: name, rows })),
      note: 'Photos and documents of the Institution are listed in files.csv by name; the files themselves are not in this export, nor are files kept for the whole Society.',
    };
    const file = archive.file(MANIFEST_FILE);
    file.write(`${JSON.stringify(manifest, null, 2)}\n`);
    file.end();
    const bytes = archive.finish();
    await lease.keep();
    await this.database.transaction(admin, async (tx) => {
      // The Society's purge began while this was read: what it stored would outlive the deletion.
      if (!(await this.deletions.holdBeforePurge(tx, work.societyId))) return;
      const fileId = await this.files.storeMade(tx, {
        societyId: work.societyId,
        institutionId: work.institutionId,
        purpose: FilePurpose.ExportCsv,
        token: run.id,
        fileName: exportFileName(institution.code, this.clock.todayIst(), run.includes_sensitive),
        bytes,
      });
      await this.runs.complete(tx, run.id, { fileId, tables }, this.clock.now());
    });
  }

  /** Super Admin acting in the Institution: reads and settles the run, and stores the file. */
  private adminTenant(work: ExportJob): TenantContext {
    return {
      personId: work.startedBy,
      roleCode: RoleCode.SuperAdmin,
      societyId: work.societyId,
      institutionIds: [work.institutionId],
    };
  }

  /** What an Owner of the Institution's Society reads of that one Institution. */
  private ownerTenant(work: ExportJob): TenantContext {
    return {
      personId: work.startedBy,
      roleCode: RoleCode.SocietyOwner,
      societyId: work.societyId,
      institutionIds: [work.institutionId],
    };
  }
}
