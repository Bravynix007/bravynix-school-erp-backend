import type { ImportRunRow } from './import.repository.js';
import { importResource, importSummary } from './import.resource.js';

const at = new Date('2026-11-15T05:00:00.000Z');
const run = (changes: Partial<ImportRunRow> = {}): ImportRunRow => ({
  id: 'run-1',
  created_at: at,
  created_by: 'person-1',
  society_id: 'society-1',
  institution_id: 'institution-1',
  import_type: 1,
  check_only: false,
  file_id: 'file-1',
  academic_year_id: 'year-1',
  run_status: 1,
  total_rows: null,
  imported_rows: 0,
  skipped_rows: 0,
  processed_rows: 0,
  row_errors: [],
  over_capacity: false,
  error_code: null,
  started_at: null,
  finished_at: null,
  ...changes,
});

describe('importResource', () => {
  it('shows a queued run with nothing counted yet', () => {
    expect(importResource(run())).toEqual({
      id: 'run-1',
      kind: 'import',
      importType: 1,
      checkOnly: false,
      runStatus: 1,
      institutionId: 'institution-1',
      createdAt: at,
      startedAt: null,
      finishedAt: null,
      result: {
        totalRows: null,
        processedRows: 0,
        importedRows: 0,
        skippedRows: 0,
        overCapacity: false,
        summary: '0 students imported, 0 row(s) skipped',
        rowErrors: [],
      },
      error: null,
    });
  });

  it('shows a finished run with its skipped rows in the words of the result', () => {
    const resource = importResource(
      run({
        run_status: 3,
        total_rows: 412,
        processed_rows: 412,
        imported_rows: 409,
        skipped_rows: 3,
        row_errors: [{ row: 4, message: "'9th' is not a recognized class" }],
        started_at: at,
        finished_at: at,
      }),
    );
    expect(resource.result).toMatchObject({
      totalRows: 412,
      summary: '409 students imported, 3 row(s) skipped',
      // A run of before row errors named their column keeps the row and the message.
      rowErrors: [
        {
          row: 4,
          column: null,
          value: null,
          message: "'9th' is not a recognized class",
          fix: null,
        },
      ],
    });
    expect(resource.error).toBeNull();
  });

  it('shows why a failed run read no row, in the language of the caller', () => {
    const failed = run({ run_status: 4, error_code: 'CSV_HEADER_INVALID', finished_at: at });
    expect(importResource(failed).error).toEqual({
      code: 'CSV_HEADER_INVALID',
      message: expect.stringContaining('the column names of the sample file') as string,
    });
  });
});

describe('importSummary', () => {
  it.each([
    [{ import_type: 1, check_only: false }, '1 students imported, 1 row(s) skipped'],
    [{ import_type: 2, check_only: false }, '1 staff imported, 1 row(s) skipped'],
    [{ import_type: 1, check_only: true }, '1 row(s) ready, 1 row(s) with mistakes'],
    [{ import_type: 2, check_only: true }, '1 row(s) ready, 1 row(s) with mistakes'],
  ])('words the result of %o', (kind, words) => {
    expect(importSummary(kind, 1, 1)).toBe(words);
  });

  it('words it in the language of the caller', () => {
    const finished = run({ run_status: 3, imported_rows: 4, skipped_rows: 1 });
    expect(importResource(finished, 'kn').result.summary).toBe(
      '4 ವಿದ್ಯಾರ್ಥಿಗಳನ್ನು ಆಮದು ಮಾಡಲಾಗಿದೆ, 1 ಸಾಲುಗಳನ್ನು ಬಿಡಲಾಗಿದೆ',
    );
  });
});
