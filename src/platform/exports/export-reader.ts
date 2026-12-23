import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Tx } from '../database/index.js';
import type { ExportArchive } from './export-archive.js';
import { csvHeader, csvLines } from './export-csv.js';
import { ExportRegistry, type ExportScope, type RegisteredTable } from './export-registry.js';
import type { ExportedTable } from './exports.rules.js';

/** How many rows one fetch of the cursor reads: a batch is written into the ZIP before the next is read. */
export const EXPORT_BATCH_ROWS = 5000;

interface CatalogColumn {
  table_name: string;
  column_name: string;
  data_type: string;
}

/**
 * Reads the tables the modules registered for one Institution and writes each as a CSV file of the archive (plan
 * decision 2). The columns come from the database catalogue, so a file has its header even when the table has no
 * row, less the columns the module leaves out, every binary column (sealed Aadhaar numbers and their hashes) and,
 * unless the export is a legal one, the sensitive columns. A legal export adds the columns the module reveals.
 *
 * A table is read through a cursor in batches, each written into the ZIP before the next is read, so the worker holds
 * one batch and the compressed archive, not the whole Institution; `keep` is called after each batch so a long export
 * keeps its job lease.
 */
@Injectable()
export class ExportReader {
  constructor(private readonly registry: ExportRegistry) {}

  async write(
    tx: Tx,
    scope: ExportScope,
    includesSensitive: boolean,
    archive: ExportArchive,
    keep: () => Promise<void>,
  ): Promise<ExportedTable[]> {
    const tables = this.registry.tables();
    const columns = await this.catalog(
      tx,
      tables.map((t) => t.table),
    );
    const written: ExportedTable[] = [];
    for (const table of tables) {
      const own = columns.get(table.table);
      if (!own) throw new Error(`The export names the table ${table.table}, which does not exist`);
      written.push(await this.writeTable(tx, table, own, scope, includesSensitive, archive, keep));
    }
    return written;
  }

  private async writeTable(
    tx: Tx,
    table: RegisteredTable,
    own: readonly CatalogColumn[],
    scope: ExportScope,
    includesSensitive: boolean,
    archive: ExportArchive,
    keep: () => Promise<void>,
  ): Promise<ExportedTable> {
    const hidden = new Set([
      ...(table.omit ?? []),
      ...(includesSensitive ? [] : (table.sensitive ?? [])),
    ]);
    const written = own
      .filter((c) => c.data_type !== 'bytea' && !hidden.has(c.column_name))
      .map((c) => c.column_name);
    const reveal = includesSensitive ? table.reveal : undefined;
    const read = [...written, ...(reveal?.reads ?? []).filter((c) => !written.includes(c))];
    const header = [...written, ...(reveal?.writes ?? [])];
    const where = table.rows?.(scope) ?? sql<boolean>`institution_id = ${scope.institutionId}`;
    const { clean } = table;
    const file = archive.file(`${table.table}.csv`);
    file.write(csvHeader(header));
    // Ordered by the first column (the ID of most tables), so two exports of the same data read alike.
    await sql`
      declare export_rows no scroll cursor for
      select ${sql.join(read.map((c) => sql.ref(c)))} from ${sql.table(table.table)} where ${where} order by 1
    `.execute(tx);
    let count = 0;
    for (;;) {
      const { rows } = await sql<Record<string, unknown>>`
        fetch forward ${sql.raw(String(EXPORT_BATCH_ROWS))} from export_rows
      `.execute(tx);
      if (rows.length === 0) break;
      count += rows.length;
      const cleaned = clean ? rows.map((row) => clean(row)) : rows;
      const lines = reveal ? cleaned.map((row) => ({ ...row, ...reveal.value(row) })) : cleaned;
      file.write(csvLines(header, lines));
      await keep();
    }
    await sql`close export_rows`.execute(tx);
    file.end();
    return { name: table.table, rows: count };
  }

  private async catalog(tx: Tx, names: readonly string[]): Promise<Map<string, CatalogColumn[]>> {
    const { rows } = await sql<CatalogColumn>`
      select table_name, column_name, data_type
        from information_schema.columns
       where table_schema = 'public' and table_name = any (${names})
       order by table_name, ordinal_position
    `.execute(tx);
    const byTable = new Map<string, CatalogColumn[]>();
    for (const row of rows) {
      const list = byTable.get(row.table_name) ?? [];
      list.push(row);
      byTable.set(row.table_name, list);
    }
    return byTable;
  }
}
