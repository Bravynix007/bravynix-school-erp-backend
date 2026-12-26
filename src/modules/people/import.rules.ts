import { PHONE_NUMBER } from '../../common/validation/phone.dto.js';

/** `import_type` and `importType`: what the file holds (API design 10.8). */
export const ImportType = { Students: 1, Staff: 2 } as const;
export type ImportType = (typeof ImportType)[keyof typeof ImportType];

/** The country code of every imported phone (API design 10.8). */
export const IMPORT_COUNTRY_CODE = '91';

/** Run results keep this many skipped rows with their reasons (DDD 9.12). */
export const MAX_ROW_ERRORS = 1_000;

/** The most of a cell a row error repeats: an email's longest. */
const MAX_VALUE = 254;

/** `run_status` of an import and `runStatus` of its operation resource (API design 16.2, DDD 9.12). */
export const RunStatus = { Queued: 1, Running: 2, Completed: 3, Failed: 4 } as const;

/** What is wrong with a row, in words an admin can act on: the column at fault (null for the whole row) and the fix. */
export interface RowProblem {
  column: string | null;
  message: string;
  fix: string;
}

/** A row error as IMP-03 shows it: the problem, the row's number and what the file holds in that column. */
export interface RowError {
  row: number;
  column: string | null;
  value: string | null;
  message: string;
  fix: string | null;
}

export const problem = (column: string | null, message: string, fix: string): RowProblem => ({
  column,
  message,
  fix,
});

/** The row error of a problem; `header` gives the column's place among the row's cells. */
export function rowError(
  header: readonly string[],
  row: { row: number; cells: readonly string[] },
  { column, message, fix }: RowProblem,
): RowError {
  const value = column === null ? undefined : row.cells[header.indexOf(column)]?.trim();
  return {
    row: row.row,
    column,
    value: value ? value.slice(0, MAX_VALUE) : null,
    message,
    fix,
  };
}

/** A row that does not have one cell for each column. */
export function columnCountProblem(
  header: readonly string[],
  cells: readonly string[],
): RowProblem | null {
  if (cells.length === header.length) return null;
  return problem(
    null,
    `Expected ${header.length} columns but found ${cells.length}`,
    'Check the row for a missing or extra comma. Put quotes around a value that has a comma.',
  );
}

/** A name matches however it is cased and spaced: "9TH" and " 9th " are the class "9th". */
export const lookupKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

const NAME_LENGTH = 100;

/** A name split at its last space: "Asha Devi Rao" is first name "Asha Devi" and last name "Rao". */
export function splitName(name: string): { firstName: string; lastName: string | null } {
  const whole = name.trim().replace(/\s+/g, ' ');
  const at = whole.lastIndexOf(' ');
  return at < 0
    ? { firstName: whole, lastName: null }
    : { firstName: whole.slice(0, at), lastName: whole.slice(at + 1) };
}

/** The person's name of a required column, split, or what is wrong with it. */
export function personName(
  column: string,
  value: string,
  missing: string,
): { name: ReturnType<typeof splitName> } | { problem: RowProblem } {
  if (value === '') return { problem: problem(column, `${column} is required`, missing) };
  const name = splitName(value);
  if (name.firstName.length > NAME_LENGTH || (name.lastName?.length ?? 0) > NAME_LENGTH) {
    return {
      problem: problem(
        column,
        `${column} is longer than ${NAME_LENGTH} characters`,
        `Use at most ${NAME_LENGTH} characters for each part of the name.`,
      ),
    };
  }
  return { name };
}

/**
 * The digits of an Indian mobile number as people write it: spaces and hyphens are dropped, and a leading `+91` before
 * ten digits is the country code, which every imported phone has anyway. `null` when what is left is not 6 to 15 digits.
 */
export function phoneDigits(text: string): string | null {
  const compact = text.replace(/[\s-]/g, '');
  const digits = /^\+91\d{10}$/.test(compact) ? compact.slice(3) : compact;
  return PHONE_NUMBER.test(digits) ? digits : null;
}

/** The mobile number of a required column, or what is wrong with it. */
export function phoneNumber(
  column: string,
  value: string,
): { phone: string } | { problem: RowProblem } {
  const fix = 'Write the mobile number, such as 9876543210.';
  if (value === '') return { problem: problem(column, `${column} is required`, fix) };
  const phone = phoneDigits(value);
  return phone === null
    ? { problem: problem(column, `${column} is not a valid phone number`, fix) }
    : { phone };
}
