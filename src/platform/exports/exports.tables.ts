import type { ColumnType, Generated } from 'kysely';

/**
 * Kysely type of `export_runs` (DDD 9.12, migration 0085): one full Institution export and how it went. Super Admin's
 * alone under row-level security.
 */
export interface ExportRunsTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  society_id: string;
  institution_id: string;
  /** 4 full Institution data, the only type V1 makes. */
  export_type: number;
  parameters: ColumnType<unknown, string | undefined, never>;
  /** A legal export: Aadhaar numbers and reported chats are in it (SDD 13.4). */
  includes_sensitive: Generated<boolean>;
  /** Why a legal export was asked for; empty otherwise. */
  reason: string | null;
  /** The ZIP (purpose 13), once the run is Completed. */
  file_id: string | null;
  /** 1 queued, 2 running, 3 completed, 4 failed. */
  run_status: Generated<number>;
  /** `[{ name, rows }]`, one per CSV file, in file order. */
  tables: ColumnType<unknown, string | undefined, string>;
  /** Why a failed run made no file. */
  error_code: string | null;
  started_at: Date | null;
  finished_at: Date | null;
}
