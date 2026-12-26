import { isEmail } from 'class-validator';
import { isCalendarDate } from '../../common/validation/calendar-date.js';
import type { CheckedRow } from './import.kind.js';
import { columnCountProblem, lookupKey, personName, phoneNumber, problem } from './import.rules.js';
import { oneOf } from './student-import.rules.js';

export const STAFF_HEADER = [
  'Name',
  'Email',
  'Phone',
  'Category',
  'Designation',
  'EmployeeID',
  'Gender',
  'JoiningDate',
  'EmploymentType',
] as const;

export const STAFF_SAMPLE = [
  'Anita Kumar,anita.kumar@example.com,9876543210,High School,Teacher,EMP001,Female,01-06-2024,Full time',
  'Farida Khan,farida.khan@example.com,9123456780,Higher Primary,,,,,',
];

/** The names a row may write, with the code each stands for (DDD 9.5). */
const GENDER_NAMES = ['Male', 'Female', 'Other'] as const;
const EMPLOYMENT_NAMES = ['Full time', 'Part time', 'Visiting', 'Contract'] as const;

const EMAIL_LENGTH = 254;
const EMPLOYEE_ID_LENGTH = 50;

/** Entries of a master list, found by the name a person types: "high school" and "High  School" are one. */
export class NameIndex {
  private readonly ids: Map<string, string>;
  readonly names: string[];

  constructor(entries: readonly { id: string; name: string }[]) {
    this.names = entries.map((entry) => entry.name);
    this.ids = new Map(entries.map((entry) => [lookupKey(entry.name), entry.id]));
  }

  find(name: string): string | undefined {
    return this.ids.get(lookupKey(name));
  }
}

/** The lists a staff row names its Category and Designation from. */
export interface StaffLists {
  categories: NameIndex;
  designations: NameIndex;
}

/** What a row says about a staff member, once it passed every rule that needs no save. */
export interface ImportedStaff {
  firstName: string;
  lastName: string | null;
  email: string;
  phone: string;
  classCategoryId: string;
  designationId: string | null;
  employeeCode: string | null;
  gender: number | null;
  joiningDate: string | null;
  employmentType: number | null;
}

/** The code of a name in a fixed list, from 1; null when it is none of them. "Full-time" reads as "Full time". */
function codeOf(names: readonly string[], value: string): number | null {
  const wanted = lookupKey(value.replace(/-/g, ' '));
  const at = names.findIndex((name) => lookupKey(name) === wanted);
  return at < 0 ? null : at + 1;
}

/** `01-06-2026` or `01/06/2026` as `2026-06-01`; null when it is not a day of the calendar. */
export function dayOf(value: string): string | null {
  const match = /^(\d{1,2})([-/])(\d{1,2})\2(\d{4})$/.exec(value);
  if (!match) return null;
  const [, date, , month, year] = match as unknown as [string, string, string, string, string];
  const day = `${year}-${month.padStart(2, '0')}-${date.padStart(2, '0')}`;
  return isCalendarDate(day) ? day : null;
}

const refused = (column: string, message: string, fix: string) => ({
  problem: problem(column, message, fix),
});

/**
 * Checks one row of the staff file (API design 10.8). The first five columns after the name follow STF-02; an empty
 * optional cell records nothing. The rules that need the database (an Employee ID already taken, a person already on
 * the staff, an email that cannot be linked) are checked when the row is saved.
 */
export function checkStaffRow(
  cells: readonly string[],
  lists: StaffLists,
): CheckedRow<ImportedStaff> {
  const count = columnCountProblem(STAFF_HEADER, cells);
  if (count) return { problem: count };
  const [name, email, phoneText, category, designation, employeeId, gender, joined, employment] =
    cells.map((cell) => cell.trim()) as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ];

  const person = personName('Name', name, 'Write the person’s name.');
  if ('problem' in person) return person;
  if (email === '') {
    return refused('Email', 'Email is required', 'Write the email this person will sign in with.');
  }
  if (email.length > EMAIL_LENGTH || !isEmail(email)) {
    return refused(
      'Email',
      'Email is not a valid email address',
      'Write it like name@example.com.',
    );
  }
  const phone = phoneNumber('Phone', phoneText);
  if ('problem' in phone) return phone;
  const categories = () => oneOf(lists.categories.names, 'There are no categories to choose yet.');
  if (category === '') return refused('Category', 'Category is required', categories());
  const classCategoryId = lists.categories.find(category);
  if (classCategoryId === undefined) {
    return refused('Category', `'${category}' is not a recognized category`, categories());
  }
  const designationId = designation === '' ? null : lists.designations.find(designation);
  if (designationId === undefined) {
    return refused(
      'Designation',
      `'${designation}' is not a recognized designation`,
      `${oneOf(lists.designations.names, 'There are no designations to choose yet.')} Or leave it empty.`,
    );
  }
  if (employeeId.length > EMPLOYEE_ID_LENGTH) {
    return refused(
      'EmployeeID',
      `EmployeeID is longer than ${EMPLOYEE_ID_LENGTH} characters`,
      `Use at most ${EMPLOYEE_ID_LENGTH} characters, or leave it empty.`,
    );
  }
  const genderCode = gender === '' ? null : codeOf(GENDER_NAMES, gender);
  if (gender !== '' && genderCode === null) {
    return refused(
      'Gender',
      `'${gender}' is not a recognized gender`,
      `${oneOf(GENDER_NAMES, '')} Or leave it empty.`,
    );
  }
  const joiningDate = joined === '' ? null : dayOf(joined);
  if (joined !== '' && joiningDate === null) {
    return refused(
      'JoiningDate',
      'JoiningDate is not a date',
      'Write it as DD-MM-YYYY, such as 01-06-2026, or leave it empty.',
    );
  }
  const employmentType = employment === '' ? null : codeOf(EMPLOYMENT_NAMES, employment);
  if (employment !== '' && employmentType === null) {
    return refused(
      'EmploymentType',
      `'${employment}' is not a recognized employment type`,
      `${oneOf(EMPLOYMENT_NAMES, '')} Or leave it empty.`,
    );
  }

  const address = email.toLowerCase();
  const uniques = [{ column: 'Email', key: address, fix: 'Each person needs their own email.' }];
  if (employeeId !== '') {
    uniques.push({
      column: 'EmployeeID',
      key: employeeId,
      fix: 'Give each person their own EmployeeID, or leave it empty.',
    });
  }
  return {
    item: {
      ...person.name,
      email: address,
      phone: phone.phone,
      classCategoryId,
      designationId,
      employeeCode: employeeId === '' ? null : employeeId,
      gender: genderCode,
      joiningDate,
      employmentType,
    },
    uniques,
  };
}
