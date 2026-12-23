import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Tx } from '../database/index.js';
import { csvOf } from './export-csv.js';
import { ExportRegistry, type ExportScope, type RegisteredTable } from './export-registry.js';
import type { ExportedTable } from './exports.rules.js';

/** One CSV file of the export. */
export interface ExportFile extends ExportedTable {
  csv: string;
}

interface CatalogColumn {
  table_name: string;
  column_name: string;
  data_type: string;
}

/**
 * Reads the tables the modules registered for one Institution and writes each as a CSV file (plan decision 2). The
 * columns come from the database catalogue, so a file has its header even when the table has no row, less the
 * columns the module leaves out, every binary column (sealed Aadhaar numbers and their hashes) and, unless the export
 * is a legal one, the sensitive columns. A legal export adds the columns the module reveals.
 */
@Injectable()
export class ExportReader {
  constructor(private readonly registry: ExportRegistry) {}

  async read(tx: Tx, scope: ExportScope, includesSensitive: boolean): Promise<ExportFile[]> {
    const tables = this.registry.tables();
    const columns = await this.catalog(
      tx,
      tables.map((t) => t.table),
    );
    const files: ExportFile[] = [];
    for (const table of tables) {
      const own = columns.get(table.table);
      if (!own) throw new Error(`The export names the table ${table.table}, which does not exist`);
      files.push(await this.readTable(tx, table, own, scope, includesSensitive));
    }
    return files;
  }

  private async readTable(
    tx: Tx,
    table: RegisteredTable,
    own: readonly CatalogColumn[],
    scope: ExportScope,
    includesSensitive: boolean,
  ): Promise<ExportFile> {
    const hidden = new Set([
      ...(table.omit ?? []),
      ...(includesSensitive ? [] : (table.sensitive ?? [])),
    ]);
    const written = own
      .filter((c) => c.data_type !== 'bytea' && !hidden.has(c.column_name))
      .map((c) => c.column_name);
    const reveal = includesSensitive ? table.reveal : undefined;
    const read = [...written, ...(reveal?.reads ?? []).filter((c) => !written.includes(c))];
    const where = table.rows?.(scope) ?? sql<boolean>`institution_id = ${scope.institutionId}`;
    // Ordered by the first column (the ID of most tables), so two exports of the same data read alike.
    const { rows } = await sql<Record<string, unknown>>`
      select ${sql.join(read.map((c) => sql.ref(c)))} from ${sql.table(table.table)} where ${where} order by 1
    `.execute(tx);
    const { clean } = table;
    const cleaned = clean ? rows.map((row) => clean(row)) : rows;
    const lines = reveal ? cleaned.map((row) => ({ ...row, ...reveal.value(row) })) : cleaned;
    return {
      name: table.table,
      rows: rows.length,
      csv: csvOf([...written, ...(reveal?.writes ?? [])], lines),
    };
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
