import { createValidationPipe } from '../../common/validation/validation.js';
import { body, problems } from '../../../test/support/dto-validation.js';
import {
  CancelMarksSheetDto,
  UnlockMarksSheetDto,
  ListMarksSheetsQueryDto,
  SaveMarksSheetDto,
  SaveStudentMarksDto,
} from './marks-sheet.dto.js';

const uuid = '0192f3b0-0000-7000-8000-000000000001';
const line = { studentEnrolmentId: uuid, isAbsent: false, obtainedMarks: 87.5 };

describe('SaveMarksSheetDto', () => {
  it('takes marked and absent lines, remarks, and a version', async () => {
    expect(await problems(body(SaveMarksSheetDto, { lines: [line] }))).toEqual([]);
    expect(
      await problems(
        body(SaveMarksSheetDto, {
          version: 3,
          lines: [
            { ...line, remarks: 'Re-checked', obtainedMarks: 0 },
            { studentEnrolmentId: uuid, isAbsent: true, obtainedMarks: null, remarks: null },
          ],
        }),
      ),
    ).toEqual([]);
  });

  it('wants one to 200 lines', async () => {
    expect(await problems(body(SaveMarksSheetDto, {}))).not.toEqual([]);
    expect(await problems(body(SaveMarksSheetDto, { lines: [] }))).not.toEqual([]);
    expect(
      await problems(body(SaveMarksSheetDto, { lines: Array.from({ length: 201 }, () => line) })),
    ).not.toEqual([]);
    expect(
      await problems(body(SaveMarksSheetDto, { lines: Array.from({ length: 200 }, () => line) })),
    ).toEqual([]);
  });

  it('refuses marks that are negative, above 1,000, with three decimals, or not a number', async () => {
    for (const obtainedMarks of [-1, 1000.01, 1.234, '5', undefined]) {
      expect(
        await problems(body(SaveMarksSheetDto, { lines: [{ ...line, obtainedMarks }] })),
      ).not.toEqual([]);
    }
    expect(
      await problems(body(SaveMarksSheetDto, { lines: [{ ...line, obtainedMarks: 1000 }] })),
    ).toEqual([]);
  });

  it('refuses a line with no student, a non-boolean Absent, a blank remark and a bad version', async () => {
    expect(
      await problems(body(SaveMarksSheetDto, { lines: [{ isAbsent: false, obtainedMarks: 1 }] })),
    ).not.toEqual([]);
    expect(
      await problems(body(SaveMarksSheetDto, { lines: [{ ...line, isAbsent: 'no' }] })),
    ).not.toEqual([]);
    expect(
      await problems(body(SaveMarksSheetDto, { lines: [{ ...line, remarks: '  ' }] })),
    ).not.toEqual([]);
    expect(await problems(body(SaveMarksSheetDto, { version: '2', lines: [line] }))).not.toEqual(
      [],
    );
    expect(await problems(body(SaveMarksSheetDto, { version: 0, lines: [line] }))).not.toEqual([]);
  });
});

const query = (value: unknown) =>
  createValidationPipe().transform(value, { type: 'query', metatype: ListMarksSheetsQueryDto });

describe('ListMarksSheetsQueryDto', () => {
  it('wants an Institution, and takes a year, an exam and a state of 1 to 3 as a query string', async () => {
    expect(await problems(query({ institutionId: uuid }))).toEqual([]);
    expect(
      await problems(
        query({ institutionId: uuid, academicYearId: uuid, examId: uuid, status: '3' }),
      ),
    ).toEqual([]);
    expect(await problems(query({}))).not.toEqual([]);
  });

  it('refuses a state that is Cancelled, unknown or not a number, and a bad ID', async () => {
    for (const status of ['0', '4', 'x', '1.5']) {
      expect(await problems(query({ institutionId: uuid, status }))).not.toEqual([]);
    }
    expect(await problems(query({ institutionId: 'nope' }))).not.toEqual([]);
    expect(await problems(query({ institutionId: uuid, examId: 'nope' }))).not.toEqual([]);
  });
});

describe('CancelMarksSheetDto', () => {
  it('takes a version and a reason of 1 to 500 characters', async () => {
    expect(
      await problems(body(CancelMarksSheetDto, { version: 2, reason: 'Wrong paper' })),
    ).toEqual([]);
    expect(
      await problems(body(CancelMarksSheetDto, { version: 2, reason: 'x'.repeat(500) })),
    ).toEqual([]);
  });

  it('refuses no reason, an empty, a blank or too long one, and no or a bad version', async () => {
    for (const value of [
      { version: 2 },
      { version: 2, reason: '' },
      { version: 2, reason: '   ' },
      { version: 2, reason: 'x'.repeat(501) },
      { version: 2, reason: 5 },
      { reason: 'Wrong paper' },
      { version: '2', reason: 'Wrong paper' },
    ]) {
      expect(await problems(body(CancelMarksSheetDto, value))).not.toEqual([]);
    }
  });
});

describe('UnlockMarksSheetDto', () => {
  it('takes a version and a reason of 1 to 500 characters', async () => {
    expect(
      await problems(body(UnlockMarksSheetDto, { version: 2, reason: 'Wrong student' })),
    ).toEqual([]);
    expect(
      await problems(body(UnlockMarksSheetDto, { version: 2, reason: 'x'.repeat(500) })),
    ).toEqual([]);
  });

  it('refuses no reason, an empty, a blank or too long one, and no or a bad version', async () => {
    for (const value of [
      { version: 2 },
      { version: 2, reason: '' },
      { version: 2, reason: '   ' },
      { version: 2, reason: 'x'.repeat(501) },
      { version: 2, reason: 5 },
      { reason: 'Wrong student' },
      { version: '2', reason: 'Wrong student' },
    ]) {
      expect(await problems(body(UnlockMarksSheetDto, value))).not.toEqual([]);
    }
  });
});

describe('SaveStudentMarksDto', () => {
  const entry = { examPaperId: uuid, isAbsent: false, obtainedMarks: 87.5 };

  it('takes marked and absent papers with remarks', async () => {
    expect(await problems(body(SaveStudentMarksDto, { marks: [entry] }))).toEqual([]);
    expect(
      await problems(
        body(SaveStudentMarksDto, {
          marks: [
            { ...entry, remarks: 'Re-checked', obtainedMarks: 1000 },
            { examPaperId: uuid, isAbsent: true, obtainedMarks: null, remarks: null },
          ],
        }),
      ),
    ).toEqual([]);
  });

  it('wants one to 50 papers', async () => {
    expect(await problems(body(SaveStudentMarksDto, {}))).not.toEqual([]);
    expect(await problems(body(SaveStudentMarksDto, { marks: [] }))).not.toEqual([]);
    expect(
      await problems(body(SaveStudentMarksDto, { marks: Array.from({ length: 51 }, () => entry) })),
    ).not.toEqual([]);
  });

  it('refuses a paper that is not an ID, bad marks, a non-boolean Absent and a blank remark', async () => {
    for (const bad of [
      { examPaperId: 'nope' },
      { examPaperId: undefined },
      { obtainedMarks: -1 },
      { obtainedMarks: 1000.01 },
      { obtainedMarks: 1.234 },
      { obtainedMarks: '5' },
      { isAbsent: 'no' },
      { remarks: '  ' },
    ]) {
      expect(
        await problems(body(SaveStudentMarksDto, { marks: [{ ...entry, ...bad }] })),
      ).not.toEqual([]);
    }
  });
});
