import { AppException } from '../../common/http/app-exception.js';
import { FieldErrorCode } from '../../common/http/error-codes.js';
import { fieldError } from '../../common/validation/field-error.js';
import { requireRevealReason } from '../identity-numbers/index.js';

/** `export_runs.run_status` (DDD 9.12): the same steps as an import's. */
export const RunStatus = {
  Queued: 1,
  Running: 2,
  Completed: 3,
  Failed: 4,
} as const;

/** `export_runs.export_type`: V1 makes only the full Institution export (PRD decision 36, API design C-09). */
export const FULL_INSTITUTION_EXPORT = 4;

/** The kind of job that writes a full Institution export. */
export const INSTITUTION_EXPORT_JOB = 'exports.institution';

/** What a run the worker gave up on says. */
export const EXPORT_FAILED = 'EXPORT_FAILED';

/** How long one read of a table may run in the worker (DDD 17.5: ten minutes, instead of the API's limit). */
export const EXPORT_STATEMENT_TIMEOUT_MS = 600_000;

/** One CSV file of the export and how many rows it holds. */
export interface ExportedTable {
  name: string;
  rows: number;
}

/**
 * The name the ZIP downloads under: the Institution's code, the day it was made (India time) and, for a legal export,
 * the word legal, so it is never mistaken for an ordinary export of the same day.
 */
export function exportFileName(institutionCode: string, day: string, legal: boolean): string {
  const code =
    institutionCode.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'institution';
  return `institution-export-${legal ? 'legal-' : ''}${code}-${day}.zip`;
}

/**
 * The reason a PLT-38 body gives, as it is stored and audited: a legal export needs one of 10 to 500 characters, the
 * rule an Aadhaar reveal follows (400 `REQUIRED`, `TOO_SHORT`, `TOO_LONG` on `reason`); an ordinary export takes none
 * (400 `FIELD_NOT_ALLOWED`). Null for an ordinary export.
 */
export function legalReason(body: { includesSensitive?: boolean; reason?: string }): string | null {
  if (body.includesSensitive !== true) {
    if (body.reason !== undefined) {
      throw AppException.validation([fieldError('reason', FieldErrorCode.FIELD_NOT_ALLOWED)]);
    }
    return null;
  }
  if (body.reason === undefined) {
    throw AppException.validation([fieldError('reason', FieldErrorCode.REQUIRED)]);
  }
  return requireRevealReason(body.reason);
}
