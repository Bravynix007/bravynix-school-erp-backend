import { message, type Language } from '../../common/i18n/messages.js';
import type { ImportRunRow } from './import.repository.js';
import { ImportType, type RowError } from './import.rules.js';
import { importTexts } from './import.texts.js';

/** IMP-03's answer: the operation resource (API design 16.2) for an import. */
export interface ImportResource {
  id: string;
  kind: 'import';
  /** 1 Students, 2 Staff. */
  importType: number;
  /** The run only reports what a run would do: `importedRows` are the rows it would add. */
  checkOnly: boolean;
  runStatus: number;
  institutionId: string;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  result: {
    /** The data rows of the file; empty until the worker has read it. */
    totalRows: number | null;
    /** How many rows the worker has settled, for a progress bar. */
    processedRows: number;
    importedRows: number;
    skippedRows: number;
    /** A section now holds more students than its capacity (PRD 7.3). */
    overCapacity: boolean;
    /** "x students imported, y row(s) skipped", or what a check found. */
    summary: string;
    /** Up to 1,000 skipped rows, in file order. */
    rowErrors: RowError[];
  };
  /** Why a failed run read no row. */
  error: { code: string; message: string } | null;
}

/** "409 students imported, 3 row(s) skipped" (PRD 7.6); a check says "409 row(s) ready, 3 row(s) with mistakes". */
export function importSummary(
  { import_type: type, check_only: checkOnly }: Pick<ImportRunRow, 'import_type' | 'check_only'>,
  imported: number,
  skipped: number,
  language?: Language,
): string {
  const texts = importTexts(language);
  if (checkOnly) return texts.checked(imported, skipped);
  return type === ImportType.Students
    ? texts.studentsImported(imported, skipped)
    : texts.staffImported(imported, skipped);
}

/** A run of before row errors named their column and fix keeps the row and the message only. */
const rowErrorOf = ({ row, message: text, column, value, fix }: RowError): RowError => ({
  row,
  column: column ?? null,
  value: value ?? null,
  message: text,
  fix: fix ?? null,
});

export function importResource(row: ImportRunRow, language?: Language): ImportResource {
  return {
    id: row.id,
    kind: 'import',
    importType: row.import_type,
    checkOnly: row.check_only,
    runStatus: row.run_status,
    institutionId: row.institution_id,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    result: {
      totalRows: row.total_rows,
      processedRows: row.processed_rows,
      importedRows: row.imported_rows,
      skippedRows: row.skipped_rows,
      overCapacity: row.over_capacity,
      summary: importSummary(row, row.imported_rows, row.skipped_rows, language),
      rowErrors: (row.row_errors as RowError[]).map(rowErrorOf),
    },
    error:
      row.error_code === null
        ? null
        : { code: row.error_code, message: message(row.error_code, language) },
  };
}
