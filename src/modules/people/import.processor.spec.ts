import { AppException } from '../../common/http/app-exception.js';
import type { Clock } from '../../common/time/clock.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { DatabaseService } from '../../platform/database/index.js';
import type { FileDirectory } from '../../platform/files/index.js';
import {
  JobLeaseLost,
  type ClaimedJob,
  type JobLease,
  type JobRegistry,
} from '../../platform/jobs/index.js';
import type { SectionDirectory } from '../academic-setup/index.js';
import type { FeeAccounts } from '../fees/index.js';
import { ImportProcessor, repeatedRows } from './import.processor.js';
import type { ImportRepository, ImportRunRow } from './import.repository.js';
import { RunStatus } from './import.rules.js';
import { staffRowProblem, StaffImport } from './staff-import.js';
import { studentRowProblem, StudentImport } from './student-import.js';
import { STUDENT_HEADER } from './student-import.rules.js';
import type { StudentService } from './student.service.js';

const conflict = (code: string) => AppException.conflict(code);
const duplicateOn = (constraint: string) =>
  Object.assign(new Error('duplicate'), { code: '23505', constraint });

describe('studentRowProblem', () => {
  it('says a roll number that is taken in the section', () => {
    expect(studentRowProblem(duplicateOn('uq_placements_roll'))).toMatchObject({
      column: 'RollNumber',
      message: 'RollNumber is already used in this section',
    });
  });

  it.each(['ROLE_CONFLICT', 'ACCOUNT_BLOCKED', 'INVALID_STATE', 'EMAIL_IN_USE'])(
    'says a guardian email that cannot be linked for %s, without repeating the email',
    (code) => {
      expect(studentRowProblem(conflict(code))).toMatchObject({
        column: 'GuardianEmail',
        message: expect.stringMatching(
          /^GuardianEmail belongs to an account that cannot/,
        ) as string,
      });
    },
  );

  it('says a year or a section that closed while the import ran', () => {
    expect(studentRowProblem(AppException.businessRule('YEAR_NOT_ACTIVE'))?.column).toBeNull();
    expect(studentRowProblem(AppException.businessRule('INACTIVE_SECTION'))?.column).toBe(
      'Section',
    );
  });

  it.each([
    ['a lost connection', Object.assign(new Error('terminated'), { code: '57P01' })],
    ['another unique violation', duplicateOn('uq_students_institution_admission_no')],
    ['a refusal that is not about the row', AppException.notFound()],
    ['something that is not an error', 'nope'],
  ])(
    'is not a problem of the row for %s, so the batch stops and the job tries again',
    (_name, error) => {
      expect(studentRowProblem(error)).toBeNull();
    },
  );
});

describe('staffRowProblem', () => {
  it.each([
    ['uq_staff_members_home_employee_code', 'EmployeeID'],
    ['uq_staff_members_society_user', 'Email'],
  ])('names the column for a row the database refuses on %s', (constraint, column) => {
    expect(staffRowProblem(duplicateOn(constraint))?.column).toBe(column);
  });

  it.each(['ROLE_CONFLICT', 'ACCOUNT_BLOCKED', 'INVALID_STATE', 'EMAIL_IN_USE'])(
    'says an email that cannot be linked for %s',
    (code) => {
      expect(staffRowProblem(conflict(code))).toMatchObject({
        column: 'Email',
        message: expect.stringContaining('cannot') as string,
      });
    },
  );

  it('says a choice that was hidden while the import ran', () => {
    expect(staffRowProblem(AppException.referenceInactive('designationId'))).toMatchObject({
      column: null,
      message: 'This choice is no longer available',
    });
  });

  it.each([
    ['a lost connection', Object.assign(new Error('terminated'), { code: '57P01' })],
    ['a refusal that is not about the row', AppException.notFound()],
  ])('is not a problem of the row for %s', (_name, error) => {
    expect(staffRowProblem(error)).toBeNull();
  });
});

/** A row of codes: each code is a value only one row may hold, and an empty first cell is a mistake. */
const rows = (...codes: (string | string[])[]) =>
  codes.map((code, at) => ({ row: at + 2, cells: [code].flat() }));
const check = (cells: readonly string[]) => {
  const uniques = cells.flatMap((key, at) =>
    key === '' || key === '!' ? [] : [{ column: at === 0 ? 'Code' : 'Other', key, fix: 'Change.' }],
  );
  return cells.includes('!')
    ? { problems: [{ column: 'Name', message: 'Name is required', fix: 'Write it.' }], uniques }
    : { item: cells, uniques };
};
const same = (column: string, row: number) => ({
  column,
  message: `Same ${column} as row ${row}`,
  fix: 'Change.',
});

describe('repeatedRows', () => {
  it('keeps the first row that holds a value and names it in each later one', () => {
    expect([...repeatedRows(rows('a', 'b', 'a', '', 'a'), check)]).toEqual([
      [4, [same('Code', 2)]],
      [6, [same('Code', 2)]],
    ]);
  });

  it('keeps a value for the row that is right, over an earlier one with a mistake', () => {
    expect([...repeatedRows(rows(['a', '!'], 'a'), check)]).toEqual([[2, [same('Code', 3)]]]);
  });

  it('finds a value that two rows with mistakes share', () => {
    expect([...repeatedRows(rows(['a', '!'], ['a', '!']), check)]).toEqual([
      [3, [same('Code', 2)]],
    ]);
  });

  it('names every value of a row that is held, and keeps none of a refused row', () => {
    const found = repeatedRows(rows(['a', 'b'], ['a', 'c'], ['d', 'c'], ['a', 'b']), check);
    // Row 3 is refused for its first value, so row 4, which is right, keeps "c".
    expect([...found]).toEqual([
      [3, [same('Code', 2), same('Other', 4)]],
      [5, [same('Code', 2), same('Other', 2)]],
    ]);
  });
});

const RUN = '11111111-1111-4111-8111-111111111111';
const job: ClaimedJob = {
  id: 'job-1',
  kind: 'students.import',
  societyId: 'society-1',
  institutionId: 'institution-1',
  startedBy: 'person-1',
  payload: { importRunId: RUN, roleCode: 2 },
  attempts: 1,
};
const lease: JobLease = { keep: () => Promise.resolve() };
const row = (changes: Partial<ImportRunRow>) =>
  ({
    id: RUN,
    file_id: 'file-1',
    academic_year_id: 'year-1',
    run_status: RunStatus.Running,
    import_type: 1,
    check_only: false,
    processed_rows: 0,
    imported_rows: 0,
    skipped_rows: 0,
    row_errors: [],
    over_capacity: false,
    ...changes,
  }) as ImportRunRow;

function build(found: ImportRunRow, locked: ImportRunRow = found) {
  const runs = {
    find: vi.fn<ImportRepository['find']>().mockResolvedValue(found),
    findForUpdate: vi.fn<ImportRepository['findForUpdate']>().mockResolvedValue(locked),
    start: vi.fn<ImportRepository['start']>(),
    settle: vi.fn<ImportRepository['settle']>(),
    fail: vi.fn<ImportRepository['fail']>(),
  };
  const files = {
    keyOf: vi.fn<FileDirectory['keyOf']>().mockResolvedValue('the-file'),
    read: vi
      .fn<FileDirectory['read']>()
      .mockResolvedValue(
        Buffer.from(`${STUDENT_HEADER.join(',')}\r\nAsha Rao,1,9th,A,Meera Rao,9876500001,\r\n`),
      ),
  };
  const students = {
    addWithin: vi.fn<StudentService['addWithin']>(),
    welcome: vi.fn<StudentService['welcome']>(),
  };
  const fees = { holdClasses: vi.fn<FeeAccounts['holdClasses']>().mockResolvedValue() };
  const sections = { openOf: vi.fn<SectionDirectory['openOf']>().mockResolvedValue([]) };
  const database = {
    transaction: vi.fn<(tenant: unknown, work: (tx: object) => unknown) => unknown>(
      (_tenant, work) => work({}),
    ),
  };
  const processor = new ImportProcessor(
    database as unknown as DatabaseService,
    runs as unknown as ImportRepository,
    files as unknown as FileDirectory,
    { record: vi.fn<AuditService['record']>() } as unknown as AuditService,
    { register: vi.fn<JobRegistry['register']>() } as unknown as JobRegistry,
    { now: () => new Date('2026-11-16T04:30:00.000Z') } as unknown as Clock,
    new StudentImport(
      students as unknown as StudentService,
      fees as unknown as FeeAccounts,
      sections as unknown as SectionDirectory,
    ),
    {} as StaffImport,
  );
  return { processor, runs, files, students, sections, fees };
}

describe('ImportProcessor.run', () => {
  it.each([RunStatus.Completed, RunStatus.Failed])(
    'does nothing for a run that is settled already (status %i): nobody is added, nothing is saved',
    async (runStatus) => {
      const { processor, runs, files, students } = build(row({ run_status: runStatus }));
      await expect(processor.run(job, lease)).resolves.toBeUndefined();
      expect(files.read).not.toHaveBeenCalled();
      expect(students.addWithin).not.toHaveBeenCalled();
      expect(runs.settle).not.toHaveBeenCalled();
      expect(runs.start).not.toHaveBeenCalled();
    },
  );

  it('throws JobLeaseLost and saves nothing when the run moved on after the lease was kept', async () => {
    // The worker read the run at 0 rows; by the time its batch locks the run, another worker has saved 100.
    const { processor, runs, students, sections } = build(
      row({ processed_rows: 0 }),
      row({ processed_rows: 100 }),
    );
    await expect(processor.run(job, lease)).rejects.toBeInstanceOf(JobLeaseLost);
    // Read once, to find the rows the file repeats; the batch read nothing.
    expect(sections.openOf).toHaveBeenCalledTimes(1);
    expect(students.addWithin).not.toHaveBeenCalled();
    expect(runs.settle).not.toHaveBeenCalled();
  });

  it('throws JobLeaseLost when the run was settled after the lease was kept', async () => {
    const { processor, runs } = build(row({}), row({ run_status: RunStatus.Completed }));
    await expect(processor.run(job, lease)).rejects.toBeInstanceOf(JobLeaseLost);
    expect(runs.settle).not.toHaveBeenCalled();
  });
});

/** The row errors the worker saves for the one student of the file, whose class the school lacks. */
async function errorsOf(payload: object) {
  const { processor, runs } = build(row({}));
  await processor.run({ ...job, payload: { importRunId: RUN, roleCode: 2, ...payload } }, lease);
  return runs.settle.mock.calls[0]![2].rowErrors;
}

describe('the language of row errors', () => {
  it('writes them in the language of the person who started the run', async () => {
    expect((await errorsOf({ language: 'kn' }))[0]).toMatchObject({
      column: 'Class',
      message: "'9th' ಎಂಬ ತರಗತಿ ಇಲ್ಲ",
    });
  });

  it('writes them in English for a job that names no language', async () => {
    expect((await errorsOf({}))[0]).toMatchObject({
      column: 'Class',
      message: "'9th' is not a recognized class",
    });
  });
});
