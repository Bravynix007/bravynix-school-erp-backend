import type { RowProblem } from './import.rules.js';
import {
  checkStaffRow,
  dayOf,
  NameIndex,
  STAFF_HEADER,
  STAFF_SAMPLE,
} from './staff-import.rules.js';

const lists = {
  categories: new NameIndex([
    { id: 'cat-high', name: 'High School' },
    { id: 'cat-upper', name: 'Higher Primary' },
  ]),
  designations: new NameIndex([{ id: 'des-teacher', name: 'Teacher' }]),
};
const good = [
  'Anita Devi Kumar',
  'Anita.Kumar@Example.com',
  '+91 98765 43210',
  ' high  school ',
  'TEACHER',
  'EMP001',
  'female',
  '1/6/2024',
  'full-time',
];
const withCell = (position: number, value: string) =>
  good.map((cell, at) => (at === position ? value : cell));
const problemsOf = (cells: string[]) =>
  (checkStaffRow(cells, lists) as { problems: RowProblem[] }).problems;
/** The one problem of a row with one wrong cell. */
const problemOf = (cells: string[]) => {
  const problems = problemsOf(cells);
  expect(problems).toHaveLength(1);
  return problems[0]!;
};

describe('checkStaffRow', () => {
  it('turns a good row into a staff member, reading names however they are cased', () => {
    expect(checkStaffRow(good, lists)).toEqual({
      item: {
        firstName: 'Anita Devi',
        lastName: 'Kumar',
        email: 'anita.kumar@example.com',
        phone: '9876543210',
        classCategoryId: 'cat-high',
        designationId: 'des-teacher',
        employeeCode: 'EMP001',
        gender: 2,
        joiningDate: '2024-06-01',
        employmentType: 1,
      },
      uniques: [
        {
          column: 'Email',
          key: 'anita.kumar@example.com',
          fix: 'Each person needs their own email.',
        },
        {
          column: 'EmployeeID',
          key: 'emp001',
          fix: 'Give each person their own EmployeeID, or leave it empty.',
        },
      ],
    });
  });

  it('records nothing for the optional cells that are empty', () => {
    const cells = good.map((cell, at) => (at >= 4 ? '' : cell));
    expect(checkStaffRow(cells, lists)).toMatchObject({
      item: {
        designationId: null,
        employeeCode: null,
        gender: null,
        joiningDate: null,
        employmentType: null,
      },
      uniques: [{ column: 'Email' }],
    });
  });

  it.each([
    ['Name', 0, '', 'Name is required'],
    ['Email', 1, '', 'Email is required'],
    ['Email', 1, 'anita.example.com', 'Email is not a valid email address'],
    ['Phone', 2, '', 'Phone is required'],
    ['Phone', 2, '12345', 'Phone is not a valid phone number'],
    ['Category', 3, '', 'Category is required'],
    ['Category', 3, 'Primary', "'Primary' is not a recognized category"],
    ['Designation', 4, 'Head', "'Head' is not a recognized designation"],
    ['EmployeeID', 5, 'E'.repeat(51), 'EmployeeID is longer than 50 characters'],
    ['Gender', 6, 'F', "'F' is not a recognized gender"],
    ['JoiningDate', 7, '2024-06-01', 'JoiningDate is not a date'],
    ['JoiningDate', 7, '31-02-2024', 'JoiningDate is not a date'],
    ['EmploymentType', 8, 'Permanent', "'Permanent' is not a recognized employment type"],
  ])('names the column %s for a row with "%s" in it', (column, position, value, message) => {
    expect(problemOf(withCell(position, value))).toMatchObject({ column, message });
  });

  it('offers the names there are in the fix', () => {
    expect(problemOf(withCell(3, 'Primary')).fix).toBe(
      'Write one of: High School, Higher Primary.',
    );
    expect(problemOf(withCell(4, 'Head')).fix).toBe('Write one of: Teacher. Or leave it empty.');
    expect(problemOf(withCell(8, 'x')).fix).toBe(
      'Write one of: Full time, Part time, Visiting, Contract. Or leave it empty.',
    );
  });

  it('says how many columns a short row has', () => {
    expect(problemOf(good.slice(0, 4))).toMatchObject({
      column: null,
      message: 'Expected 9 columns but found 4',
    });
  });

  it('names every wrong column of a row at once', () => {
    const cells = ['', 'x', '1', 'Primary', 'Head', 'E'.repeat(51), 'F', '2024', 'Permanent'];
    expect(problemsOf(cells).map((found) => found.column)).toEqual([...STAFF_HEADER]);
  });

  it('holds the values of the cells that are right in a row with a mistake', () => {
    expect(checkStaffRow(withCell(2, '12'), lists).uniques).toMatchObject([
      { column: 'Email', key: 'anita.kumar@example.com' },
      { column: 'EmployeeID', key: 'emp001' },
    ]);
    const none = good.map((cell, at) => (at === 1 ? 'x' : at === 5 ? '' : cell));
    expect(checkStaffRow(none, lists).uniques).toEqual([]);
  });

  it('accepts its own sample rows with the seeded lists', () => {
    for (const line of STAFF_SAMPLE) {
      expect(checkStaffRow(line.split(','), lists)).toHaveProperty('item');
    }
  });
});

describe('dayOf', () => {
  it.each([
    ['01-06-2026', '2026-06-01'],
    ['1/6/2026', '2026-06-01'],
    ['29-02-2028', '2028-02-29'],
  ])('reads %s as %s', (typed, day) => {
    expect(dayOf(typed)).toBe(day);
  });

  it.each(['29-02-2027', '2026-06-01', '01-06-26', '01-06/2026', 'June 1'])(
    'refuses %s',
    (typed) => {
      expect(dayOf(typed)).toBeNull();
    },
  );
});
