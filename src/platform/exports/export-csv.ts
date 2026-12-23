/** Starts a cell that a spreadsheet would run as a formula (OWASP CSV injection). */
const FORMULA_START = /^[=+\-@\t\r]/;
/** A plain number may start with a sign and stays as it is: an amount of -50.00 is not a formula. */
const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?$/;
const NEEDS_QUOTES = /[",\r\n]|^\s|\s$/;

/** Byte order mark, so a spreadsheet reads the names in every Indian script as UTF-8. */
const BOM = '\uFEFF';

/** One value as the text of its cell. Dates are ISO 8601 in UTC; JSON and arrays are written as JSON. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    return FORMULA_START.test(value) && !PLAIN_NUMBER.test(value) ? `'${value}` : value;
  }
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

function quoted(text: string): string {
  return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The start of an RFC 4180 CSV file: the byte order mark and the header line. */
export function csvHeader(header: readonly string[]): string {
  return `${BOM}${header.map(quoted).join(',')}\r\n`;
}

/** The lines of some rows, each cell in header order and each line ended, to follow `csvHeader`. */
export function csvLines(
  header: readonly string[],
  rows: readonly Readonly<Record<string, unknown>>[],
): string {
  let text = '';
  for (const row of rows)
    text += `${header.map((name) => quoted(cellText(row[name]))).join(',')}\r\n`;
  return text;
}
