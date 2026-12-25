import { Injectable } from '@nestjs/common';
import type { RawBuilder, SqlBool } from 'kysely';

/** The Institution an export is of. */
export interface ExportScope {
  societyId: string;
  institutionId: string;
}

/**
 * Columns a legal export adds to a table, worked out from columns that are never written themselves: the Aadhaar
 * number, opened from its sealed bytes (SDD 13.4).
 */
export interface ExportReveal {
  /** Columns read for `value` and left out of the file. */
  reads: readonly string[];
  /** The columns `value` adds, after the table's own. */
  writes: readonly string[];
  value(row: Readonly<Record<string, unknown>>): Record<string, string | null>;
}

/**
 * What the deletion of a departed Society does with a table's rows (PRD 9.10, DDD 14.4): `delete` removes the
 * Society's, `trim` removes some of them (the audit log keeps BravyNix's own), `tombstone` keeps the row with its
 * personal and contact details cleared, `keep` leaves it (BravyNix's billing, the platform's reference lists).
 */
export type PurgeRule = 'delete' | 'trim' | 'tombstone' | 'keep';

/** A table the export does not write, with the reason, and what a Society's deletion does with it. */
export interface LeftOutTable {
  reason: string;
  purge: PurgeRule;
}

/** One table of a module, as the full Institution export writes it: one CSV file named after the table. */
export interface ExportTable {
  table: string;
  purge: PurgeRule;
  /**
   * Which rows are the Institution's: by default `institution_id` is the Institution. A table of the whole Society
   * names its own rule (the staff who work at the Institution, the Society's subjects).
   */
  rows?: (scope: ExportScope) => RawBuilder<SqlBool>;
  /** Columns never written: keys of the store, a search column made from others. Binary columns never are. */
  omit?: readonly string[];
  /** Columns written only in a legal export (sensitivity R, DDD 15.5). */
  sensitive?: readonly string[];
  /** Columns only a legal export adds. */
  reveal?: ExportReveal;
  /** Changes the values of each row before it is written, in every export: keys that live inside a JSON column. */
  clean?: (row: Readonly<Record<string, unknown>>) => Record<string, unknown>;
}

/** A table the export writes, with the module that owns it. */
export interface RegisteredTable extends ExportTable {
  module: string;
}

/**
 * What each table holds of a Society: whether the full Institution export writes it (PLT-38, plan decision 2) and what
 * the deletion of a departed Society does with it (PLT-62). Each module names its own tables when it starts (SDD 9.3
 * rule 1: a module owns its tables): the ones the export writes, and the ones it leaves out with the reason (the job
 * queue, today's AI chats). A table of an Institution that no module names is caught by the integration test, so a new
 * table is never left out, or written, or survives a deletion, without a decision.
 */
@Injectable()
export class ExportRegistry {
  private readonly written = new Map<string, RegisteredTable>();
  private readonly left = new Map<string, LeftOutTable & { module: string }>();

  add(
    module: string,
    tables: readonly ExportTable[],
    leftOut: Readonly<Record<string, LeftOutTable>> = {},
  ): void {
    for (const table of tables) {
      this.claim(table.table);
      this.written.set(table.table, { ...table, module });
    }
    for (const [table, rule] of Object.entries(leftOut)) {
      this.claim(table);
      this.left.set(table, { ...rule, module });
    }
  }

  /** The tables the export writes, by name, so the files of the ZIP come in a fixed order. */
  tables(): RegisteredTable[] {
    return [...this.written.values()].toSorted((a, b) => a.table.localeCompare(b.table));
  }

  /** Every table a module has decided on, written or left out. */
  decided(): Set<string> {
    return new Set([...this.written.keys(), ...this.left.keys()]);
  }

  /** What a Society's deletion does with each table that a module has decided on. */
  purgeRules(): Map<string, PurgeRule> {
    return new Map([...this.written, ...this.left].map(([table, rule]) => [table, rule.purge]));
  }

  private claim(table: string): void {
    if (this.written.has(table) || this.left.has(table)) {
      throw new Error(`The export already has a rule for the table ${table}`);
    }
  }
}
