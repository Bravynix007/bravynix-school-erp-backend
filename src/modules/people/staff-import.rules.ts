import { isEmail } from 'class-validator';
import { isCalendarDate } from '../../common/validation/calendar-date.js';
import type { CheckedRow } from './import.kind.js';
import {
  columnCountProblem,
  lookupKey,
  personName,
  phoneNumber,
  problem,
  quoted,
  RowCheck,
  type Checked,
} from './import.rules.js';
import { importTexts } from './import.texts.js';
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

/** The login email of a row, lower-cased. */
function emailOf(email: string): Checked<string> {
  const texts = importTexts();
  if (email === '') return refused('Email', texts.required('Email'), texts.writeLoginEmail);
  if (email.length > EMAIL_LENGTH || !isEmail(email)) {
    return refused('Email', texts.invalidEmail('Email'), texts.writeEmail);
  }
  return { value: email.toLowerCase() };
}

function categoryOf(categories: NameIndex, name: string): Checked<string> {
  const texts = importTexts();
  const fix = () => oneOf(categories.names, texts.noCategories);
  if (name === '') return refused('Category', texts.required('Category'), fix());
  const id = categories.find(name);
  return id === undefined
    ? refused('Category', texts.notACategory(quoted(name)), fix())
    : { value: id };
}

function designationOf(designations: NameIndex, name: string): Checked<string | null> {
  if (name === '') return { value: null };
  const id = designations.find(name);
  const texts = importTexts();
  return id === undefined
    ? refused(
        'Designation',
        texts.notADesignation(quoted(name)),
        texts.orLeaveEmpty(oneOf(designations.names, texts.noDesignations)),
      )
    : { value: id };
}

function employeeCodeOf(employeeId: string): Checked<string | null> {
  if (employeeId.length > EMPLOYEE_ID_LENGTH) {
    const texts = importTexts();
    return refused(
      'EmployeeID',
      texts.longerThan('EmployeeID', EMPLOYEE_ID_LENGTH),
      texts.useAtMostOrEmpty(EMPLOYEE_ID_LENGTH),
    );
  }
  return { value: employeeId === '' ? null : employeeId };
}

/** The code of a cell that names one of a fixed list; null for an empty cell. */
function choiceOf(
  column: string,
  unknown: (value: string) => string,
  names: readonly string[],
  value: string,
): Checked<number | null> {
  if (value === '') return { value: null };
  const code = codeOf(names, value);
  return code === null
    ? refused(column, unknown(quoted(value)), importTexts().orLeaveEmpty(oneOf(names, '')))
    : { value: code };
}

function joiningDateOf(value: string): Checked<string | null> {
  if (value === '') return { value: null };
  const day = dayOf(value);
  return day === null
    ? refused('JoiningDate', importTexts().notADate('JoiningDate'), importTexts().writeDate)
    : { value: day };
}

/**
 * Checks one row of the staff file (API design 10.8), every column of it. The first five columns after the name follow
 * STF-02; an empty optional cell records nothing. The rules that need the database (an Employee ID already taken, a
 * person already on the staff, an email that cannot be linked) are checked when the row is saved.
 */
export function checkStaffRow(
  cells: readonly string[],
  lists: StaffLists,
): CheckedRow<ImportedStaff> {
  const count = columnCountProblem(STAFF_HEADER, cells);
  if (count) return { problems: [count], uniques: [] };
  const [
    name,
    emailText,
    phoneText,
    category,
    designation,
    employeeId,
    gender,
    joined,
    employment,
  ] = cells.map((cell) => cell.trim()) as [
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

  const texts = importTexts();
  const check = new RowCheck();
  const person = check.take(personName('Name', name, texts.writePersonName));
  const email = check.take(emailOf(emailText));
  const phone = check.take(phoneNumber('Phone', phoneText));
  const classCategoryId = check.take(categoryOf(lists.categories, category));
  const designationId = check.take(designationOf(lists.designations, designation));
  const employeeCode = check.take(employeeCodeOf(employeeId));
  const genderCode = check.take(choiceOf('Gender', texts.notAGender, GENDER_NAMES, gender));
  const joiningDate = check.take(joiningDateOf(joined));
  const employmentType = check.take(
    choiceOf('EmploymentType', texts.notAnEmploymentType, EMPLOYMENT_NAMES, employment),
  );

  const uniques = [];
  if (email !== undefined) {
    uniques.push({ column: 'Email', key: email, fix: texts.ownEmail });
  }
  if (employeeCode !== undefined && employeeCode !== null) {
    uniques.push({
      column: 'EmployeeID',
      // As the database compares them: "EMP1" and "emp1" are one Employee ID.
      key: employeeCode.toLowerCase(),
      fix: texts.ownEmployeeId,
    });
  }
  if (
    person === undefined ||
    email === undefined ||
    phone === undefined ||
    classCategoryId === undefined ||
    designationId === undefined ||
    employeeCode === undefined ||
    genderCode === undefined ||
    joiningDate === undefined ||
    employmentType === undefined
  ) {
    return { problems: check.problems, uniques };
  }
  return {
    item: {
      ...person,
      email,
      phone,
      classCategoryId,
      designationId,
      employeeCode,
      gender: genderCode,
      joiningDate,
      employmentType,
    },
    uniques,
  };
}
