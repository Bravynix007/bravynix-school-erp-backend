import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import type { Language } from '../../common/i18n/messages.js';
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
import type { ImportBatch, ImportKind, ImportScope, SavedRow, UniqueValue } from './import.kind.js';
import { ImportRepository, type ImportProgress, type ImportRunRow } from './import.repository.js';
import { importTexts } from './import.texts.js';
import {
  ImportType,
  MAX_ROW_ERRORS,
  problem,
  RunStatus,
  rowError,
  type RowError,
  type RowProblem,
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
  /** The language of the person who started the run, which its row errors are written in. */
  language: Language;
}

function payloadOf(job: ClaimedJob): ImportPayload {
  const { importRunId, roleCode, language = 'en' } = (job.payload ?? {}) as Partial<ImportPayload>;
  if (!isUuid(importRunId) || typeof roleCode !== 'number') {
    throw new Error('An import job needs an import run and a role');
  }
  // A job queued before it carried a language is written in English.
  return { importRunId, roleCode, language };
}

const holdKey = ({ column, key }: UniqueValue) => `${column}:${key}`;

/**
 * The values of rows that another row of the file holds, which only one row may, by row number. A value is kept by the
 * first row that holds it and is otherwise right, else by the first that holds it at all, so the file reads the same way
 * however its batches fall.
 */
export function repeatedRows(
  rows: readonly CsvRow[],
  check: ImportBatch<unknown>['check'],
): Map<number, RowProblem[]> {
  const checked = rows.map(({ row, cells }) => ({ row, result: check(cells) }));
  const holder = new Map<string, number>();
  const claim = (row: number, uniques: readonly UniqueValue[]) => {
    for (const unique of uniques)
      if (!holder.has(holdKey(unique))) holder.set(holdKey(unique), row);
  };
  // A right row that repeats any value is refused, so it keeps none of its values.
  for (const { row, result } of checked) {
    if ('item' in result && !result.uniques.some((unique) => holder.has(holdKey(unique)))) {
      claim(row, result.uniques);
    }
  }
  for (const { row, result } of checked) {
    if ('problems' in result) claim(row, result.uniques);
  }
  const repeats = new Map<number, RowProblem[]>();
  for (const { row, result } of checked) {
    const found = result.uniques.flatMap((unique) => {
      const kept = holder.get(holdKey(unique));
      return kept === undefined || kept === row
        ? []
        : [problem(unique.column, importTexts().sameAsRow(unique.column, kept), unique.fix)];
    });
    if (found.length > 0) repeats.set(row, found);
  }
  return repeats;
}

/** The problems of a row in the order of its columns; one of the whole row comes first. */
function inColumnOrder(header: readonly string[], problems: RowProblem[]): RowProblem[] {
  const place = ({ column }: RowProblem) => (column === null ? -1 : header.indexOf(column));
  return problems.toSorted((one, other) => place(one) - place(other));
}

/**
 * The worker side of IMP-02 (API design 10.8, SDD 11.2): reads the file, checks each row, and adds the students or
 * staff 100 rows to a transaction. A row that breaks a rule is skipped with every reason and never stops the run. The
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
    const { importRunId, roleCode, language } = payloadOf(job);
    if (job.startedBy === null || job.institutionId === null) {
      throw new Error('An import job needs the person who started it and an Institution');
    }
    const by = job.startedBy;
    const context = this.contextOf(job, by, roleCode);
    await RequestContext.run(
      { requestId: job.id, language, personId: by, societyId: job.societyId, roleCode },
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
    const key = await this.database.transaction(context.tenant, (tx) =>
      this.files.keyOf(tx, run.file_id),
    );
    const content = await this.files.read(key);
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
      return repeatedRows(rows, (cells) => batch.check(cells));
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
    repeats: ReadonlyMap<number, RowProblem[]>,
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
      // Each row with everything that is wrong with it, or the item to save.
      const checked = slice.map((row) => {
        const result = batch.check(row.cells);
        const problems = [
          ...('problems' in result ? result.problems : []),
          ...(repeats.get(row.row) ?? []),
        ];
        return 'item' in result && problems.length === 0
          ? { row, item: result.item }
          : { row, problems: inColumnOrder(kind.header, problems) };
      });
      await batch.hold(checked.flatMap((entry) => ('item' in entry ? [entry.item] : [])));
      const progress: ImportProgress = {
        processedRows: done + slice.length,
        importedRows: run.imported_rows,
        skippedRows: run.skipped_rows,
        rowErrors: run.row_errors as RowError[],
        overCapacity: run.over_capacity,
      };
      if (run.check_only) await sql`savepoint ${sql.id(CHECK_SAVEPOINT)}`.execute(tx);
      const errors: RowError[] = [];
      for (const entry of checked) {
        const outcome =
          'item' in entry
            ? await this.saveRow(tx, kind, batch, entry.row, entry.item)
            : { errors: entry.problems.map((found) => rowError(kind.header, entry.row, found)) };
        if ('errors' in outcome) {
          progress.skippedRows += 1;
          errors.push(...outcome.errors);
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

  /** One row that passed its checks: added, or skipped with the database's reason. The row runs under a savepoint so a refusal leaves the batch intact. */
  private async saveRow(
    tx: Tx,
    kind: ImportKind,
    batch: ImportBatch<unknown>,
    row: CsvRow,
    item: unknown,
  ): Promise<SavedRow | { errors: RowError[] }> {
    await sql`savepoint ${sql.id(ROW_SAVEPOINT)}`.execute(tx);
    try {
      const saved = await batch.save(item);
      await sql`release savepoint ${sql.id(ROW_SAVEPOINT)}`.execute(tx);
      return saved;
    } catch (error) {
      await sql`rollback to savepoint ${sql.id(ROW_SAVEPOINT)}`.execute(tx);
      const refused = kind.refusal(error);
      if (refused === null) throw error;
      return { errors: [rowError(kind.header, row, refused)] };
    }
  }
}
