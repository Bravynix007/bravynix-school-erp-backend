import { AppException } from '../../common/http/app-exception.js';
import {
  requireComplete,
  requireLineShape,
  requireOnRoll,
  requireOnRolls,
  requireStudentMarksShape,
  requireWithinMax,
  requireWithinMaxima,
  sameLine,
  sameLines,
  type SheetLine,
  type StudentMark,
} from './marks-sheet.rules.js';

const line = (overrides: Partial<SheetLine> = {}): SheetLine => ({
  studentEnrolmentId: 'enrolment-1',
  isAbsent: false,
  obtainedMarks: 40,
  remarks: null,
  ...overrides,
});

function refusal(work: () => void) {
  try {
    work();
  } catch (error) {
    if (error instanceof AppException) {
      return {
        status: error.status as number,
        code: error.code,
        errors: (error.options.errors ?? []).map((e) => [e.field, e.code]),
      };
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('requireLineShape', () => {
  it('passes lines of different students, marked or absent', () => {
    expect(() =>
      requireLineShape([
        line(),
        line({ studentEnrolmentId: 'enrolment-2', isAbsent: true, obtainedMarks: null }),
        line({ studentEnrolmentId: 'enrolment-3', obtainedMarks: 0 }),
      ]),
    ).not.toThrow();
  });

  it('refuses a student named twice, on the second line', () => {
    expect(refusal(() => requireLineShape([line(), line({ obtainedMarks: 41 })]))).toEqual({
      status: 400,
      code: 'VALIDATION_FAILED',
      errors: [['lines[1].studentEnrolmentId', 'DUPLICATE']],
    });
  });

  it('refuses an absent student with marks, and a present one without', () => {
    expect(
      refusal(() =>
        requireLineShape([
          line({ isAbsent: true }),
          line({ studentEnrolmentId: 'enrolment-2', obtainedMarks: null }),
        ]),
      ).errors,
    ).toEqual([
      ['lines[0].obtainedMarks', 'INVALID_VALUE'],
      ['lines[1].obtainedMarks', 'INVALID_VALUE'],
    ]);
  });
});

describe('requireOnRoll', () => {
  it('passes students on the roll, and names each stranger', () => {
    const onRoll = new Set(['enrolment-1', 'enrolment-2']);
    expect(() =>
      requireOnRoll([line(), line({ studentEnrolmentId: 'enrolment-2' })], onRoll),
    ).not.toThrow();
    expect(
      refusal(() =>
        requireOnRoll(
          [line({ studentEnrolmentId: 'x' }), line(), line({ studentEnrolmentId: 'y' })],
          onRoll,
        ),
      ),
    ).toEqual({
      status: 422,
      code: 'STUDENT_NOT_IN_SECTION',
      errors: [
        ['lines[0].studentEnrolmentId', 'STUDENT_NOT_IN_SECTION'],
        ['lines[2].studentEnrolmentId', 'STUDENT_NOT_IN_SECTION'],
      ],
    });
  });
});

describe('requireWithinMax', () => {
  it('allows marks up to and including the maximum, and ignores an absent student', () => {
    expect(() =>
      requireWithinMax(
        [
          line({ obtainedMarks: 100 }),
          line({ studentEnrolmentId: 'enrolment-2', isAbsent: true, obtainedMarks: null }),
        ],
        100,
      ),
    ).not.toThrow();
  });

  it('names each line above it', () => {
    expect(
      refusal(() =>
        requireWithinMax([line({ obtainedMarks: 100.01 }), line({ studentEnrolmentId: 'b' })], 100),
      ),
    ).toEqual({
      status: 422,
      code: 'MARKS_ABOVE_MAX',
      errors: [['lines[0].obtainedMarks', 'MARKS_ABOVE_MAX']],
    });
  });
});

describe('sameLine and sameLines', () => {
  it('tells a line from another by marks, Absent and remarks', () => {
    expect(sameLine(line(), line())).toBe(true);
    expect(sameLine(line(), line({ obtainedMarks: 41 }))).toBe(false);
    expect(sameLine(line(), line({ remarks: 'late' }))).toBe(false);
    expect(sameLine(line(), line({ isAbsent: true, obtainedMarks: null }))).toBe(false);
  });

  it('is the same sheet when every student has the same line, in any order', () => {
    const a = line();
    const b = line({ studentEnrolmentId: 'enrolment-2', obtainedMarks: 12.5 });
    expect(sameLines([a, b], [b, a])).toBe(true);
  });

  it('is another sheet when a student is added, removed, changed or swapped for another', () => {
    const a = line();
    const b = line({ studentEnrolmentId: 'enrolment-2' });
    expect(sameLines([a], [a, b])).toBe(false);
    expect(sameLines([a, b], [a])).toBe(false);
    expect(sameLines([a], [line({ obtainedMarks: 39 })])).toBe(false);
    expect(sameLines([a], [b])).toBe(false);
  });
});

describe('requireComplete', () => {
  it('passes when every student on the roll has a line, marks or Absent, whatever else the sheet holds', () => {
    expect(() =>
      requireComplete(
        ['e1', 'e2'],
        [
          line({ studentEnrolmentId: 'e1' }),
          line({ studentEnrolmentId: 'e2', isAbsent: true, obtainedMarks: null }),
          line({ studentEnrolmentId: 'left' }),
        ],
      ),
    ).not.toThrow();
    expect(() => requireComplete([], [])).not.toThrow();
  });

  it('is 422 MARKS_INCOMPLETE with how many students have no line', () => {
    const error = (() => {
      try {
        requireComplete(['e1', 'e2', 'e3'], [line({ studentEnrolmentId: 'e1' })]);
      } catch (thrown) {
        return thrown as AppException;
      }
      throw new Error('expected a refusal');
    })();
    expect(error).toMatchObject({ status: 422, code: 'MARKS_INCOMPLETE' });
    expect(error.options.details).toEqual({ missing: 2 });
  });
});

const mark = (overrides: Partial<StudentMark> = {}): StudentMark => ({
  examPaperId: 'paper-1',
  isAbsent: false,
  obtainedMarks: 40,
  remarks: null,
  ...overrides,
});

describe('requireStudentMarksShape', () => {
  it('passes marks on different papers, Absent with no marks', () => {
    expect(() =>
      requireStudentMarksShape([
        mark(),
        mark({ examPaperId: 'paper-2', isAbsent: true, obtainedMarks: null }),
      ]),
    ).not.toThrow();
  });

  it('is 400 DUPLICATE on the second naming of a paper and INVALID_VALUE on marks that disagree with Absent', () => {
    expect(
      refusal(() =>
        requireStudentMarksShape([
          mark(),
          mark(),
          mark({ examPaperId: 'paper-2', isAbsent: true }),
          mark({ examPaperId: 'paper-3', obtainedMarks: null }),
        ]),
      ),
    ).toEqual({
      status: 400,
      code: 'VALIDATION_FAILED',
      errors: [
        ['marks[1].examPaperId', 'DUPLICATE'],
        ['marks[2].obtainedMarks', 'INVALID_VALUE'],
        ['marks[3].obtainedMarks', 'INVALID_VALUE'],
      ],
    });
  });
});

describe('requireOnRolls and requireWithinMaxima', () => {
  const marks = [mark(), mark({ examPaperId: 'paper-2', obtainedMarks: 90 })];

  it('is 422 STUDENT_NOT_IN_SECTION with one error for each paper whose roll lacks the student', () => {
    expect(() => requireOnRolls(marks, new Set(['paper-1', 'paper-2']))).not.toThrow();
    expect(refusal(() => requireOnRolls(marks, new Set(['paper-2'])))).toEqual({
      status: 422,
      code: 'STUDENT_NOT_IN_SECTION',
      errors: [['marks[0].examPaperId', 'STUDENT_NOT_IN_SECTION']],
    });
  });

  it('is 422 MARKS_ABOVE_MAX with one error for each mark over its own paper’s maximum, and takes the maximum itself', () => {
    expect(() =>
      requireWithinMaxima(
        marks,
        new Map([
          ['paper-1', 40],
          ['paper-2', 90],
        ]),
      ),
    ).not.toThrow();
    expect(
      refusal(() =>
        requireWithinMaxima(
          marks,
          new Map([
            ['paper-1', 100],
            ['paper-2', 80],
          ]),
        ),
      ),
    ).toEqual({
      status: 422,
      code: 'MARKS_ABOVE_MAX',
      errors: [['marks[1].obtainedMarks', 'MARKS_ABOVE_MAX']],
    });
  });
});
