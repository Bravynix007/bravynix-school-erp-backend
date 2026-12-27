/** `import_type` and `importType`: what the file holds (API design 10.8). */
export const ImportType = { Students: 1, Staff: 2 } as const;
export type ImportType = (typeof ImportType)[keyof typeof ImportType];

/** The country code of every imported phone (API design 10.8). */
export const IMPORT_COUNTRY_CODE = '91';

/** Run results keep this many skipped rows with their reasons (DDD 9.12). */
export const MAX_ROW_ERRORS = 1_000;

/** The most of a cell a row error repeats, in its `value` or quoted in its message: an email's longest. */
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

/** As much of a cell as a row error repeats. A character is never cut in half: the database refuses one that is. */
export function cut(text: string): string {
  if (text.length <= MAX_VALUE) return text;
  const last = text.charCodeAt(MAX_VALUE - 1);
  const halved = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, halved ? MAX_VALUE - 1 : MAX_VALUE);
}

/** A cell as a message quotes it. */
export const quoted = (text: string): string => `'${cut(text)}'`;

/** What a cell says, or what is wrong with it. */
export type Checked<Value> = { value: Value } | { problem: RowProblem };

/** Gathers what is wrong with the cells of a row, so an admin hears every mistake of it at once. */
export class RowCheck {
  readonly problems: RowProblem[] = [];

  /** The value of a checked cell; `undefined` when the cell is wrong, with its problem kept. */
  take<Value>(checked: Checked<Value>): Value | undefined {
    if ('value' in checked) return checked.value;
    this.problems.push(checked.problem);
    return undefined;
  }
}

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
    value: value ? cut(value) : null,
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
): Checked<ReturnType<typeof splitName>> {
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
  return { value: name };
}

/**
 * The 10 digits of a mobile number as people write it (API design 10.8): spaces and hyphens are dropped, and so is a
 * leading 91 or +91 before the 10 digits, the country code every imported phone has anyway. `null` for anything else.
 */
export function phoneDigits(text: string): string | null {
  const match = /^(?:\+?91)?(\d{10})$/.exec(text.replace(/[\s-]/g, ''));
  return match ? match[1]! : null;
}

/** The mobile number of a required column, or what is wrong with it. */
export function phoneNumber(column: string, value: string): Checked<string> {
  const fix = 'Write the 10-digit mobile number, such as 9876543210.';
  if (value === '') return { problem: problem(column, `${column} is required`, fix) };
  const phone = phoneDigits(value);
  return phone === null
    ? { problem: problem(column, `${column} is not a valid phone number`, fix) }
    : { value: phone };
}
