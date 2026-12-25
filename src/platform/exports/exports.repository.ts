import { Injectable } from '@nestjs/common';
import type { Insertable, Selectable } from 'kysely';
import type { Tx } from '../database/index.js';
import type { ExportRunsTable } from './exports.tables.js';
import { RunStatus, type ExportedTable } from './exports.rules.js';

export type ExportRunRow = Selectable<ExportRunsTable>;
export type NewExportRun = Insertable<ExportRunsTable>;

/** A finished export, and when it finished. */
export interface CompletedExport {
  id: string;
  at: Date;
}

/** Queries on `export_runs`; every one runs in the caller's transaction, under row-level security (Super Admin). */
@Injectable()
export class ExportsRepository {
  find(tx: Tx, id: string): Promise<ExportRunRow | undefined> {
    return tx.selectFrom('export_runs').selectAll().where('id', '=', id).executeTakeFirst();
  }

  /** The runs of an Institution, newest first, with how many there are. */
  async listOf(
    tx: Tx,
    institutionId: string,
    page: { limit: number; offset: number },
  ): Promise<{ rows: ExportRunRow[]; total: number }> {
    const { total } = await tx
      .selectFrom('export_runs')
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .where('institution_id', '=', institutionId)
      .executeTakeFirstOrThrow();
    const rows = await tx
      .selectFrom('export_runs')
      .selectAll()
      .where('institution_id', '=', institutionId)
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return { rows, total: Number(total) };
  }

  /** The latest finished export of each Institution of the Society that still has one, by Institution ID. */
  async latestCompleted(tx: Tx, societyId: string): Promise<Map<string, CompletedExport>> {
    const rows = await tx
      .selectFrom('export_runs')
      .select(['institution_id', 'id', 'finished_at'])
      .distinctOn('institution_id')
      .where('society_id', '=', societyId)
      .where('run_status', '=', RunStatus.Completed)
      .orderBy('institution_id')
      .orderBy('finished_at', 'desc')
      .execute();
    return new Map(rows.map((row) => [row.institution_id, { id: row.id, at: row.finished_at! }]));
  }

  insert(tx: Tx, values: NewExportRun): Promise<ExportRunRow> {
    return tx.insertInto('export_runs').values(values).returningAll().executeTakeFirstOrThrow();
  }

  /** Queued to Running; a run that is Running already keeps its first start. */
  async start(tx: Tx, id: string, at: Date): Promise<void> {
    await tx
      .updateTable('export_runs')
      .set({ run_status: RunStatus.Running, started_at: at })
      .where('id', '=', id)
      .where('run_status', '=', RunStatus.Queued)
      .execute();
  }

  /** Running to Completed, with its file; a run settled already is left as it is. */
  async complete(
    tx: Tx,
    id: string,
    done: { fileId: string; tables: readonly ExportedTable[] },
    at: Date,
  ): Promise<void> {
    await tx
      .updateTable('export_runs')
      .set({
        run_status: RunStatus.Completed,
        file_id: done.fileId,
        tables: JSON.stringify(done.tables),
        finished_at: at,
      })
      .where('id', '=', id)
      .where('run_status', '<=', RunStatus.Running)
      .execute();
  }

  /** Queued or Running to Failed; a run settled already is left as it is. */
  async fail(tx: Tx, id: string, code: string, at: Date): Promise<void> {
    await tx
      .updateTable('export_runs')
      .set({ run_status: RunStatus.Failed, error_code: code, finished_at: at })
      .where('id', '=', id)
      .where('run_status', '<=', RunStatus.Running)
      .execute();
  }
}
