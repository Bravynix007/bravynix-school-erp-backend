import { message, type Language } from '../../common/i18n/messages.js';
import type { ExportRunRow } from './exports.repository.js';
import type { ExportedTable } from './exports.rules.js';

/** PLT-50's answer: the operation resource (API design 16.2) for a full Institution export. */
export interface ExportResource {
  id: string;
  kind: 'export';
  runStatus: number;
  institutionId: string;
  /** A legal export, with Aadhaar numbers and reported chats in it. */
  includesSensitive: boolean;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  /** Once Completed: the ZIP, downloaded through PLT-52, and its files with their row counts. */
  result: { fileId: string; tables: ExportedTable[] } | null;
  /** Why a failed run made no file. */
  error: { code: string; message: string } | null;
}

export function exportResource(row: ExportRunRow, language?: Language): ExportResource {
  return {
    id: row.id,
    kind: 'export',
    runStatus: row.run_status,
    institutionId: row.institution_id,
    includesSensitive: row.includes_sensitive,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    result:
      row.file_id === null ? null : { fileId: row.file_id, tables: row.tables as ExportedTable[] },
    error:
      row.error_code === null
        ? null
        : { code: row.error_code, message: message(row.error_code, language) },
  };
}
