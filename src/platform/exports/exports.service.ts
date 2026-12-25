import { HttpStatus, Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode, ResultCode } from '../../common/http/error-codes.js';
import { newId } from '../../common/ids/ids.js';
import { pageMeta, pageOffset, type PageQueryDto } from '../../common/pagination/pagination.js';
import { RequestContext } from '../../common/request-context/request-context.js';
import { AuditService } from '../audit/index.js';
import { DatabaseService, isDuplicateOn, platformTenant, type Tx } from '../database/index.js';
import { FileDirectory, FilePurpose, type DownloadTicket } from '../files/index.js';
import { IdempotencyService } from '../idempotency/index.js';
import { JobQueue } from '../jobs/index.js';
import {
  InstitutionDirectory,
  SocietyDeletionRecords,
  type InstitutionRef,
} from '../tenancy/index.js';
import type { StartExportDto } from './exports.dto.js';
import { ExportsRepository, type CompletedExport } from './exports.repository.js';
import { exportResource, type ExportResource } from './exports.resource.js';
import {
  FULL_INSTITUTION_EXPORT,
  INSTITUTION_EXPORT_JOB,
  RunStatus,
  legalReason,
} from './exports.rules.js';

/** The name the idempotency store and the audit log keep with a start (API design 14.5, 20.3). */
const OPERATION = 'exports.start';
const ONE_RUNNING = 'uq_export_runs_running';

/** PLT-38's answer: the run to poll. */
export interface ExportStarted {
  exportId: string;
  runStatus: number;
}

/**
 * PLT-38 and PLT-50 to PLT-52 (API design 16, PRD decision 36): Super Admin's full export of one Institution, which the
 * worker writes (`InstitutionExportProcessor`). The API checks the request, records the run and queues the job; the
 * console polls PLT-50 until the run is Completed or Failed, then asks PLT-52 for a link. An Institution that is
 * deactivated (a school that leaves, DDD 14.4) can still be exported. One run at a time for an Institution.
 */
@Injectable()
export class ExportsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly runs: ExportsRepository,
    private readonly institutions: InstitutionDirectory,
    private readonly files: FileDirectory,
    private readonly idempotency: IdempotencyService,
    private readonly queue: JobQueue,
    private readonly audit: AuditService,
    private readonly deletions: SocietyDeletionRecords,
  ) {}

  /** The latest finished export of each Institution of the Society that still has one, by Institution ID. */
  latestCompleted(tx: Tx, societyId: string): Promise<Map<string, CompletedExport>> {
    return this.runs.latestCompleted(tx, societyId);
  }

  /**
   * PLT-38: records the run and queues it. 404 for an Institution that does not exist; 400 when a legal export has no
   * reason or an ordinary one has one; 409 `EXPORT_ALREADY_RUNNING` while another run of the Institution is Queued or
   * Running. The start is audited as `exports.start`, with the reason of a legal export.
   */
  async start(
    principal: Principal,
    institutionId: string,
    key: string | string[] | undefined,
    body: StartExportDto,
  ): Promise<ApiResult<ExportStarted>> {
    const reason = legalReason(body);
    const includesSensitive = reason !== null;
    const institution = await this.require(principal, institutionId);
    return this.idempotency.run(
      {
        tenant: platformTenant(principal, institution.societyId, [institution.id]),
        key,
        operation: OPERATION,
        request: { institutionId, ...body },
      },
      async (tx) => {
        // A Society whose purge has begun gives no more exports: its records and files are going.
        if (!(await this.deletions.holdBeforePurge(tx, institution.societyId))) {
          throw AppException.conflict(ErrorCode.INVALID_STATE);
        }
        const id = newId();
        try {
          await this.runs.insert(tx, {
            id,
            created_by: principal.personId,
            society_id: institution.societyId,
            institution_id: institution.id,
            export_type: FULL_INSTITUTION_EXPORT,
            includes_sensitive: includesSensitive,
            reason,
          });
        } catch (error) {
          if (isDuplicateOn(error, ONE_RUNNING)) {
            throw AppException.conflict(ErrorCode.EXPORT_ALREADY_RUNNING);
          }
          throw error;
        }
        await this.queue.enqueue(tx, {
          kind: INSTITUTION_EXPORT_JOB,
          societyId: institution.societyId,
          institutionId: institution.id,
          startedBy: principal.personId,
          payload: { exportRunId: id },
        });
        await this.audit.record(tx, {
          action: OPERATION,
          societyId: institution.societyId,
          institutionId: institution.id,
          entityType: 'export_run',
          entityId: id,
          reason: reason ?? undefined,
          after: { includesSensitive },
        });
        return {
          result: new ApiResult<ExportStarted>(
            { exportId: id, runStatus: RunStatus.Queued },
            {
              status: HttpStatus.ACCEPTED,
              code: ResultCode.ACCEPTED,
              headers: { Location: `/v1/platform/exports/${id}`, 'Retry-After': '2' },
            },
          ),
          resourceId: id,
        };
      },
    );
  }

  /** PLT-50: the run and, once it has finished, its file or why it failed. 404 for a run that does not exist. */
  async get(principal: Principal, id: string): Promise<ExportResource> {
    const run = await this.database.transaction(platformTenant(principal), (tx) =>
      this.runs.find(tx, id),
    );
    if (!run) throw AppException.notFound();
    return exportResource(run, RequestContext.current()?.language);
  }

  /** PLT-51: the Institution's runs of the last 7 days, newest first (404 for an Institution that does not exist). */
  async list(
    principal: Principal,
    institutionId: string,
    query: PageQueryDto,
  ): Promise<ApiResult<ExportResource[]>> {
    await this.require(principal, institutionId);
    const { rows, total } = await this.database.transaction(platformTenant(principal), (tx) =>
      this.runs.listOf(tx, institutionId, {
        limit: query.limit,
        offset: pageOffset(query.page, query.limit),
      }),
    );
    const language = RequestContext.current()?.language;
    return ApiResult.list(
      rows.map((row) => exportResource(row, language)),
      pageMeta(query.page, query.limit, total),
    );
  }

  /**
   * PLT-52: a five-minute link to the ZIP of a Completed run (API design 15.3). 404 for a run that does not exist or
   * whose file has gone (7 days); 409 `EXPORT_NOT_READY` while it is Queued or Running, or when it Failed. Each link is
   * audited as `exports.download` before it is made.
   */
  async download(principal: Principal, id: string): Promise<DownloadTicket> {
    const run = await this.database.transaction(platformTenant(principal), (tx) =>
      this.runs.find(tx, id),
    );
    if (!run) throw AppException.notFound();
    if (run.run_status !== RunStatus.Completed || run.file_id === null) {
      throw AppException.conflict(ErrorCode.EXPORT_NOT_READY);
    }
    const fileId = run.file_id;
    return this.database.transaction(
      platformTenant(principal, run.society_id, [run.institution_id]),
      async (tx) => {
        await this.audit.record(tx, {
          action: 'exports.download',
          societyId: run.society_id,
          institutionId: run.institution_id,
          entityType: 'export_run',
          entityId: run.id,
        });
        const link = await this.files.linkTo(tx, fileId, FilePurpose.ExportCsv);
        if (!link) throw AppException.notFound();
        return link;
      },
    );
  }

  private async require(principal: Principal, institutionId: string): Promise<InstitutionRef> {
    const institution = await this.database.transaction(platformTenant(principal), (tx) =>
      this.institutions.find(tx, institutionId),
    );
    if (!institution) throw AppException.notFound();
    return institution;
  }
}
