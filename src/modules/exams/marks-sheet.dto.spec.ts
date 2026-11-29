import { body, problems } from '../../../test/support/dto-validation.js';
import { SaveMarksSheetDto } from './marks-sheet.dto.js';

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
