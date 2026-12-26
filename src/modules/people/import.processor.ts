import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { isUuid } from '../../common/ids/ids.js';
import { RequestContext } from '../../common/request-context/request-context.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService } from '../../platform/audit/index.js';
import { DatabaseService, type Tx } from '../../platform/database/index.js';
import { FileDirectory } from '../../platform/files/index.js';
import {
  JobLeaseLost,
  JobRegistry,
  type ClaimedJob,
  type JobHandler,
  type JobLease,
} from '../../platform/jobs/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';
import { CsvFailure, CsvRejected, readImportCsv, type CsvRow } from './import.csv.js';
import type { ImportBatch, ImportKind, ImportScope, SavedRow } from './import.kind.js';
import { ImportRepository, type ImportProgress, type ImportRunRow } from './import.repository.js';
import {
  ImportType,
  MAX_ROW_ERRORS,
  problem,
  RunStatus,
  rowError,
  type RowError,
} from './import.rules.js';
import { StaffImport } from './staff-import.js';
import { StudentImport } from './student-import.js';

/** The kind of job that settles a CSV import, of students or of staff: queued jobs carry the first name it had. */
export const IMPORT_JOB = 'students.import';

/** Rows saved in one transaction, and so the most a restart can ask the worker to redo (SDD 11.2). */
export const IMPORT_BATCH_ROWS = 100;

/** What a run that stopped before the end says (the worker gave up on it). */
export const IMPORT_FAILED = 'IMPORT_FAILED';

const ROW_SAVEPOINT = 'import_row';
/** Around the saves of a batch that only checks, which are all undone. */
const CHECK_SAVEPOINT = 'import_check';

interface ImportPayload {
  importRunId: string;
  roleCode: number;
}

function payloadOf(job: ClaimedJob): ImportPayload {
  const { importRunId, roleCode } = (job.payload ?? {}) as Partial<ImportPayload>;
  if (!isUuid(importRunId) || typeof roleCode !== 'number') {
    throw new Error('An import job needs an import run and a role');
  }
  return { importRunId, roleCode };
}

/**
 * The rows that repeat a value only one row of a file may hold, with their errors by row number. The first row that
 * holds it and is otherwise right keeps it, so the file reads the same way however its batches fall.
 */
export function repeatedRows(
  header: readonly string[],
  rows: readonly CsvRow[],
  check: ImportBatch<unknown>['check'],
): Map<number, RowError> {
  const holder = new Map<string, number>();
  const repeats = new Map<number, RowError>();
  for (const row of rows) {
    const checked = check(row.cells);
    if ('problem' in checked) continue;
    const keys = checked.uniques.map((unique) => ({
      ...unique,
      at: `${unique.column}:${unique.key}`,
    }));
    const repeated = keys.find((unique) => holder.has(unique.at));
    if (repeated) {
      const { column, fix, at } = repeated;
      const found = problem(column, `Same ${column} as row ${holder.get(at)}`, fix);
      repeats.set(row.row, rowError(header, row, found));
    } else {
      for (const unique of keys) holder.set(unique.at, row.row);
    }
  }
  return repeats;
}

/**
 * The worker side of IMP-02 (API design 10.8, SDD 11.2): reads the file, checks each row, and adds the students or
 * staff 100 rows to a transaction. A row that breaks a rule is skipped with its reason and never stops the run. The
 * run's progress moves in the transaction of each batch, so a worker that dies resumes after the last batch committed
 * and nobody is added twice. A file that cannot be read at all (a wrong header, too many rows) fails the run with
 * nobody added. The people added get the same welcome mail as STU-02 or STF-02 sends, after each batch commits.
 *
 * A run that only checks does the same work and undoes each batch's saves before it commits, so it refuses exactly
 * the rows a real run would and adds nobody.
 */
@Injectable()
export class ImportProcessor implements JobHandler, OnModuleInit {
  readonly kind = IMPORT_JOB;
  private readonly logger = new Logger(ImportProcessor.name);
  private readonly kinds: Readonly<Record<number, ImportKind>>;

  constructor(
    private readonly database: DatabaseService,
    private readonly runs: ImportRepository,
    private readonly files: FileDirectory,
    private readonly audit: AuditService,
    private readonly registry: JobRegistry,
    private readonly clock: Clock,
    students: StudentImport,
    staff: StaffImport,
  ) {
    this.kinds = { [ImportType.Students]: students, [ImportType.Staff]: staff };
  }
  onModuleInit(): void {
    this.registry.register(this);
  }

  async run(job: ClaimedJob, lease: JobLease): Promise<void> {
    const { importRunId, roleCode } = payloadOf(job);
    if (job.startedBy === null || job.institutionId === null) {
      throw new Error('An import job needs the person who started it and an Institution');
    }
    const by = job.startedBy;
    const context = this.contextOf(job, by, roleCode);
    await RequestContext.run(
      { requestId: job.id, language: 'en', personId: by, societyId: job.societyId, roleCode },
      async () => {
        const run = await this.database.transaction(context.tenant, (tx) =>
          this.runs.find(tx, importRunId),
        );
        // A run that is settled already (the job was claimed again after the last batch) or swept has nothing left.
        if (run === undefined || run.run_status > RunStatus.Running) return;
        await this.process(run, context, by, roleCode, lease);
      },
    );
  }

  async fail(job: ClaimedJob, reason: string): Promise<void> {
    this.logger.error({ jobId: job.id, reason }, 'An import stopped for good');
    const { importRunId, roleCode } = payloadOf(job);
    if (job.startedBy === null || job.institutionId === null) return;
    const context = this.contextOf(job, job.startedBy, roleCode);
    await this.database.transaction(context.tenant, (tx) =>
      this.runs.fail(tx, importRunId, { code: IMPORT_FAILED }, this.clock.now()),
    );
  }

  private contextOf(job: ClaimedJob, by: string, roleCode: number): InstitutionContext {
    const institutionId = job.institutionId!;
    return {
      institutionId,
      societyId: job.societyId,
      tenant: { personId: by, societyId: job.societyId, institutionIds: [institutionId], roleCode },
    };
  }

  private async process(
    run: ImportRunRow,
    context: InstitutionContext,
    by: string,
    roleCode: number,
    lease: JobLease,
  ): Promise<void> {
    const kind = this.kinds[run.import_type]!;
    const scope: ImportScope = {
      context,
      tenant: await kind.tenantOf(context, roleCode),
      run,
      by,
      roleCode,
    };
    const content = await this.database.transaction(context.tenant, (tx) =>
      this.files.contentOf(tx, run.file_id),
    );
    let rows: CsvRow[];
    try {
      if (content === null) throw new CsvRejected(CsvFailure.Unreadable);
      rows = readImportCsv(content, kind.header);
    } catch (error) {
      if (!(error instanceof CsvRejected)) throw error;
      await this.database.transaction(context.tenant, (tx) =>
        this.runs.fail(tx, run.id, { code: error.code }, this.clock.now()),
      );
      return;
    }
    if (run.run_status === RunStatus.Queued) {
      await this.database.transaction(context.tenant, (tx) =>
        this.runs.start(tx, run.id, rows.length, this.clock.now()),
      );
    }
    const repeats = await this.database.transaction(scope.tenant, async (tx) => {
      const batch = await kind.batch(tx, scope);
      return repeatedRows(kind.header, rows, (cells) => batch.check(cells));
    });

    let done = run.processed_rows;
    do {
      await lease.keep();
      done = await this.settleBatch(kind, scope, rows, repeats, done);
    } while (done < rows.length);
  }

  /** Saves the batch that starts after `done` rows and returns how many rows are settled; the last batch completes the run. */
  private async settleBatch(
    kind: ImportKind,
    scope: ImportScope,
    rows: readonly CsvRow[],
    repeats: ReadonlyMap<number, RowError>,
    done: number,
  ): Promise<number> {
    const { context, run: claimed } = scope;
    const slice = rows.slice(done, done + IMPORT_BATCH_ROWS);
    const welcomes: (() => void)[] = [];
    const settled = await this.database.transaction(scope.tenant, async (tx) => {
      const run = await this.runs.findForUpdate(tx, claimed.id);
      // Another worker has moved the run on since this one claimed it: the lease was lost.
      if (run === undefined || run.run_status > RunStatus.Running || run.processed_rows !== done) {
        throw new JobLeaseLost();
      }
      const batch = await kind.batch(tx, scope);
      const checked = slice.map((row) => {
        const repeat = repeats.get(row.row);
        return { row, result: repeat ? { error: repeat } : batch.check(row.cells) };
      });
      await batch.hold(checked.flatMap(({ result }) => ('item' in result ? [result.item] : [])));
      const progress: ImportProgress = {
        processedRows: done + slice.length,
        importedRows: run.imported_rows,
        skippedRows: run.skipped_rows,
        rowErrors: run.row_errors as RowError[],
        overCapacity: run.over_capacity,
      };
      if (run.check_only) await sql`savepoint ${sql.id(CHECK_SAVEPOINT)}`.execute(tx);
      const errors: RowError[] = [];
      for (const { row, result } of checked) {
        const outcome =
          'error' in result
            ? result
            : 'problem' in result
              ? { error: rowError(kind.header, row, result.problem) }
              : await this.saveRow(tx, kind, batch, row, result.item);
        if ('error' in outcome) {
          progress.skippedRows += 1;
          errors.push(outcome.error);
        } else {
          progress.importedRows += 1;
          if (!run.check_only) {
            welcomes.push(outcome.welcome);
            progress.overCapacity ||= outcome.overCapacity;
          }
        }
      }
      if (run.check_only) {
        await sql`rollback to savepoint ${sql.id(CHECK_SAVEPOINT)}`.execute(tx);
      }
      progress.rowErrors = [...progress.rowErrors, ...errors].slice(0, MAX_ROW_ERRORS);
      const finished = progress.processedRows >= rows.length;
      await this.runs.settle(tx, run.id, progress, finished ? this.clock.now() : null);
      if (finished) {
        await this.audit.record(tx, {
          action: 'import.finished',
          institutionId: context.institutionId,
          entityType: 'import_run',
          entityId: run.id,
          after: {
            importedRows: progress.importedRows,
            skippedRows: progress.skippedRows,
            ...(run.check_only ? { checkOnly: true } : {}),
          },
        });
      }
      return progress.processedRows;
    });
    for (const welcome of welcomes) welcome();
    return settled;
  }

  /** One row: skipped with its reason, or added. The row runs under a savepoint so a refusal leaves the batch intact. */
  private async saveRow(
    tx: Tx,
    kind: ImportKind,
    batch: ImportBatch<unknown>,
    row: CsvRow,
    item: unknown,
  ): Promise<SavedRow | { error: RowError }> {
    await sql`savepoint ${sql.id(ROW_SAVEPOINT)}`.execute(tx);
    try {
      const saved = await batch.save(item);
      await sql`release savepoint ${sql.id(ROW_SAVEPOINT)}`.execute(tx);
      return saved;
    } catch (error) {
      await sql`rollback to savepoint ${sql.id(ROW_SAVEPOINT)}`.execute(tx);
      const refused = kind.refusal(error);
      if (refused === null) throw error;
      return { error: rowError(kind.header, row, refused) };
    }
  }
}
