import type { OpenSection } from '../academic-setup/index.js';
import type { RowProblem } from './import.rules.js';
import { checkStudentRow, SectionIndex, STUDENT_SAMPLE } from './student-import.rules.js';

const section = (className: string, sectionName: string, n: number): OpenSection => ({
  sectionId: `section-${n}`,
  classId: `class-${className}`,
  className,
  sectionName,
});
const index = new SectionIndex([
  section('9th', 'A', 1),
  section('9th', 'B', 2),
  section('Nursery', 'A', 3),
]);
const good = ['Asha Devi Rao', '14', '9th', 'A', 'Meera Rao', '9876543210', 'Meera@Example.com'];
const problemsOf = (cells: string[], sections = index) =>
  (checkStudentRow(cells, sections) as { problems: RowProblem[] }).problems;
/** The one problem of a row with one wrong cell. */
const problemOf = (cells: string[]) => {
  const problems = problemsOf(cells);
  expect(problems).toHaveLength(1);
  return problems[0]!;
};
const message = (cells: string[]) => problemOf(cells).message;
const withCell = (position: number, value: string) =>
  good.map((cell, at) => (at === position ? value : cell));

describe('checkStudentRow', () => {
  it('turns a good row into a student with one guardian', () => {
    expect(checkStudentRow(good, index)).toEqual({
      item: {
        firstName: 'Asha Devi',
        lastName: 'Rao',
        rollNumber: '14',
        classId: 'class-9th',
        sectionId: 'section-1',
        guardian: {
          firstName: 'Meera',
          lastName: 'Rao',
          phone: '9876543210',
          email: 'meera@example.com',
        },
      },
      uniques: [
        {
          column: 'RollNumber',
          key: 'section-1|14',
          fix: 'Give each student in a section their own roll number.',
        },
      ],
    });
  });

  it('finds the class and section however they are cased or spaced', () => {
    const typed = good.map((cell, at) => (at === 2 ? ' 9TH ' : at === 3 ? ' b ' : cell));
    expect(checkStudentRow(typed, index)).toMatchObject({ item: { sectionId: 'section-2' } });
  });

  it('gives a guardian with one name no last name', () => {
    expect(checkStudentRow(withCell(4, 'Meera'), index)).toMatchObject({
      item: { guardian: { firstName: 'Meera', lastName: null } },
    });
  });

  it.each([
    ['a missing name', 0, '', 'Name is required'],
    ['a missing roll number', 1, ' ', 'RollNumber is required'],
    [
      'a roll number over 20 characters',
      1,
      '1'.repeat(21),
      'RollNumber is longer than 20 characters',
    ],
    ['a missing class', 2, '', 'Class is required'],
    ['an unknown class', 2, '9th grade', "'9th grade' is not a recognized class"],
    ['a missing section', 3, '', 'Section is required'],
    ['a section the class does not have', 3, 'Z', "'Z' is not a recognized section of class '9th'"],
    ['a missing guardian name', 4, '', 'GuardianName is required'],
    ['a missing guardian phone', 5, '', 'GuardianPhone is required'],
    ['a missing guardian email', 6, '', 'GuardianEmail is required'],
    ['a phone of letters', 5, 'call me', 'GuardianPhone is not a valid phone number'],
    ['a phone of 5 digits', 5, '12345', 'GuardianPhone is not a valid phone number'],
    [
      'an email without an at sign',
      6,
      'meera.example.com',
      'GuardianEmail is not a valid email address',
    ],
  ])('skips a row with %s', (_name, position, value, expected) => {
    expect(message(withCell(position, value))).toBe(expected);
  });

  it('skips a name of 101 characters in a part', () => {
    expect(message(withCell(0, `${'a'.repeat(101)} Rao`))).toBe(
      'Name is longer than 100 characters',
    );
    expect(message(withCell(4, `${'a'.repeat(101)} Rao`))).toBe(
      'GuardianName is longer than 100 characters',
    );
  });

  it('looks for the section among the sections of the class that was named', () => {
    const nursery = good.map((cell, at) => (at === 2 ? 'Nursery' : at === 3 ? 'B' : cell));
    expect(message(nursery)).toBe("'B' is not a recognized section of class 'Nursery'");
  });

  it('skips a row with too many or too few cells and says how many it found', () => {
    expect(message(good.slice(0, 5))).toBe('Expected 7 columns but found 5');
    expect(message([...good, 'extra'])).toBe('Expected 7 columns but found 8');
  });

  it('never repeats a phone number or an email in a message, as the result is kept for 7 days', () => {
    expect(message(withCell(5, '98765abc'))).not.toContain('98765');
    expect(message(withCell(6, 'someone@@example.com'))).not.toContain('someone');
  });

  it.each([
    ['Name', 0, '', 'Write the student’s name.'],
    ['Class', 2, '10th', 'Write one of: 9th, Nursery.'],
    ['Section', 3, 'Z', 'Write one of: A, B.'],
    ['GuardianPhone', 5, '12', 'Write the 10-digit mobile number, such as 9876543210.'],
    ['GuardianEmail', 6, '', 'Write the email this person will sign in with.'],
    ['GuardianEmail', 6, 'x@', 'Write it like name@example.com.'],
  ])('names the column %s and how to fix it', (column, position, value, fix) => {
    expect(problemOf(withCell(position, value))).toMatchObject({ column, fix });
  });

  it('says what to do when the school has no class to name', () => {
    expect(problemsOf(good, new SectionIndex([]))[0]!.fix).toBe(
      'Add the class in School setup first.',
    );
  });

  it('names every wrong column of a row at once', () => {
    const cells = ['', '', '9th', 'Z', '', '12', 'x@'];
    expect(problemsOf(cells).map((found) => found.column)).toEqual([
      'Name',
      'RollNumber',
      'Section',
      'GuardianName',
      'GuardianPhone',
      'GuardianEmail',
    ]);
  });

  it('asks for a section too when the class is not known, but judges none', () => {
    expect(problemsOf(withCell(2, '10th')).map((found) => found.column)).toEqual(['Class']);
    const both = good.map((cell, at) => (at === 2 ? '10th' : at === 3 ? '' : cell));
    expect(problemsOf(both)).toMatchObject([
      { column: 'Class' },
      { column: 'Section', fix: 'Write the section, such as A.' },
    ]);
  });

  it('quotes a long cell no further than it repeats it', () => {
    expect(message(withCell(2, 'x'.repeat(900_000)))).toBe(
      `'${'x'.repeat(254)}' is not a recognized class`,
    );
  });

  it('holds a roll number as the database compares it, also for a row with another mistake', () => {
    const typed = good.map((cell, at) => (at === 1 ? '1A' : at === 5 ? '12' : cell));
    expect(checkStudentRow(typed, index).uniques).toMatchObject([{ key: 'section-1|1a' }]);
  });

  it.each([
    ['the class', 2, '10th'],
    ['the roll number', 1, ''],
  ])('holds no roll number when %s is wrong', (_name, position, value) => {
    expect(checkStudentRow(withCell(position, value), index).uniques).toEqual([]);
  });
});

describe('STUDENT_SAMPLE', () => {
  it('has only rows the upload takes, in a school with its class and section', () => {
    const school = new SectionIndex([section('5th', 'A', 1)]);
    for (const row of STUDENT_SAMPLE) {
      expect(checkStudentRow(row.split(','), school)).toHaveProperty('item');
    }
  });
});
