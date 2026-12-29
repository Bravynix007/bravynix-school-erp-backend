import { isEmail } from 'class-validator';
import type { OpenSection } from '../academic-setup/index.js';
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

export const STUDENT_HEADER = [
  'Name',
  'RollNumber',
  'Class',
  'Section',
  'GuardianName',
  'GuardianPhone',
  'GuardianEmail',
] as const;

export const STUDENT_SAMPLE = [
  'Asha Rao,1,5th,A,Meera Rao,9876543210,meera.rao@example.com',
  'Kabir Shah,2,5th,A,Imran Shah,9123456780,imran.shah@example.com',
];

const ROLL_NUMBER_LENGTH = 20;
const EMAIL_LENGTH = 254;
/** The most names a fix offers; a school has about this many classes. */
const NAMES_OFFERED = 20;

/** The active classes and sections of an Institution, found by the name a person types. */
export class SectionIndex {
  private readonly classes = new Map<string, OpenSection[]>();

  constructor(sections: readonly OpenSection[]) {
    for (const section of sections) {
      const key = lookupKey(section.className);
      this.classes.set(key, [...(this.classes.get(key) ?? []), section]);
    }
  }

  hasClass(name: string): boolean {
    return this.classes.has(lookupKey(name));
  }

  find(className: string, sectionName: string): OpenSection | undefined {
    const wanted = lookupKey(sectionName);
    return this.classes.get(lookupKey(className))?.find((s) => lookupKey(s.sectionName) === wanted);
  }

  classNames(): string[] {
    return [...this.classes.values()].map((sections) => sections[0]!.className);
  }

  sectionNames(className: string): string[] {
    return (this.classes.get(lookupKey(className)) ?? []).map((section) => section.sectionName);
  }
}

/** "Write one of: A, B.", or what to do when the school has none to name. */
export function oneOf(names: readonly string[], none: string): string {
  if (names.length === 0) return none;
  return importTexts().writeOneOf(
    names.slice(0, NAMES_OFFERED).join(', '),
    names.length > NAMES_OFFERED,
  );
}

/** What a row says about a student, once it passed every rule that needs no lookup of the student's own. */
export interface ImportedStudent {
  firstName: string;
  lastName: string | null;
  rollNumber: string;
  classId: string;
  sectionId: string;
  guardian: {
    firstName: string;
    lastName: string | null;
    phone: string;
    email: string;
  };
}

const refused = (column: string, message: string, fix: string) => ({
  problem: problem(column, message, fix),
});

function rollNumberOf(rollNumber: string): Checked<string> {
  const texts = importTexts();
  if (rollNumber === '') {
    return refused('RollNumber', texts.required('RollNumber'), texts.writeRollNumber);
  }
  if (rollNumber.length > ROLL_NUMBER_LENGTH) {
    return refused(
      'RollNumber',
      texts.longerThan('RollNumber', ROLL_NUMBER_LENGTH),
      texts.useAtMost(ROLL_NUMBER_LENGTH),
    );
  }
  return { value: rollNumber };
}

/** The section a row names. Under a class that is not known no section can be, so only the class is at fault. */
function sectionOf(
  sections: SectionIndex,
  className: string,
  sectionName: string,
  check: RowCheck,
): OpenSection | undefined {
  const texts = importTexts();
  const classes = () => oneOf(sections.classNames(), texts.addClassFirst);
  const known = sections.hasClass(className);
  if (className === '') check.take(refused('Class', texts.required('Class'), classes()));
  else if (!known) {
    check.take(refused('Class', texts.notAClass(quoted(className)), classes()));
  }
  const inClass = () =>
    known ? oneOf(sections.sectionNames(className), texts.addSectionFirst) : texts.writeSection;
  if (sectionName === '') {
    return check.take(refused('Section', texts.required('Section'), inClass()));
  }
  if (!known) return undefined;
  const section = sections.find(className, sectionName);
  return check.take(
    section
      ? { value: section }
      : refused('Section', texts.notASection(quoted(sectionName), quoted(className)), inClass()),
  );
}

/** The guardian email of a row, lower-cased: the row's one guardian is the primary, so it cannot be left empty. */
function guardianEmailOf(email: string): Checked<string> {
  const texts = importTexts();
  if (email === '') {
    return refused('GuardianEmail', texts.required('GuardianEmail'), texts.writeLoginEmail);
  }
  if (email.length > EMAIL_LENGTH || !isEmail(email)) {
    return refused('GuardianEmail', texts.invalidEmail('GuardianEmail'), texts.writeEmail);
  }
  return { value: email.toLowerCase() };
}

/**
 * Checks one row of the student file (API design 10.8), every column of it. The message names the problem with a class
 * or section name as it was typed: "'9th' is not a recognized class". A phone number or an email is never repeated in a
 * message or a fix; the row error carries the cell beside them. The rules that need the database (a roll number already
 * taken, a guardian email that cannot be linked) are checked when the row is saved.
 */
export function checkStudentRow(
  cells: readonly string[],
  sections: SectionIndex,
): CheckedRow<ImportedStudent> {
  const count = columnCountProblem(STUDENT_HEADER, cells);
  if (count) return { problems: [count], uniques: [] };
  const [name, rollText, className, sectionName, guardianName, guardianPhone, guardianEmail] =
    cells.map((cell) => cell.trim()) as [string, string, string, string, string, string, string];

  const texts = importTexts();
  const check = new RowCheck();
  const student = check.take(personName('Name', name, texts.writeStudentName));
  const rollNumber = check.take(rollNumberOf(rollText));
  const section = sectionOf(sections, className, sectionName, check);
  const guardian = check.take(personName('GuardianName', guardianName, texts.writeGuardianName));
  const phone = check.take(phoneNumber('GuardianPhone', guardianPhone));
  const email = check.take(guardianEmailOf(guardianEmail));

  const uniques =
    section === undefined || rollNumber === undefined
      ? []
      : [
          {
            column: 'RollNumber',
            // As the database compares them: "1a" and "1A" are one roll number.
            key: `${section.sectionId}|${rollNumber.toLowerCase()}`,
            fix: texts.ownRollNumber,
          },
        ];
  if (
    student === undefined ||
    rollNumber === undefined ||
    section === undefined ||
    guardian === undefined ||
    phone === undefined ||
    email === undefined
  ) {
    return { problems: check.problems, uniques };
  }

  return {
    item: {
      ...student,
      rollNumber,
      classId: section.classId,
      sectionId: section.sectionId,
      guardian: { ...guardian, phone, email },
    },
    uniques,
  };
}
