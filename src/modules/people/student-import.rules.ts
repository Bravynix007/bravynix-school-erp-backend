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
  'Kabir Shah,2,5th,A,Imran Shah,9123456780,',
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
  const more = names.length > NAMES_OFFERED ? ', and others' : '';
  return `Write one of: ${names.slice(0, NAMES_OFFERED).join(', ')}${more}.`;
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
    email: string | null;
  };
}

const refused = (column: string, message: string, fix: string) => ({
  problem: problem(column, message, fix),
});

function rollNumberOf(rollNumber: string): Checked<string> {
  if (rollNumber === '') {
    return refused('RollNumber', 'RollNumber is required', 'Write the student’s roll number.');
  }
  if (rollNumber.length > ROLL_NUMBER_LENGTH) {
    return refused(
      'RollNumber',
      `RollNumber is longer than ${ROLL_NUMBER_LENGTH} characters`,
      `Use at most ${ROLL_NUMBER_LENGTH} characters.`,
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
  const classes = () => oneOf(sections.classNames(), 'Add the class in School setup first.');
  const known = sections.hasClass(className);
  if (className === '') check.take(refused('Class', 'Class is required', classes()));
  else if (!known) {
    check.take(refused('Class', `${quoted(className)} is not a recognized class`, classes()));
  }
  const inClass = () =>
    known
      ? oneOf(sections.sectionNames(className), 'Add a section to the class first.')
      : 'Write the section, such as A.';
  if (sectionName === '') return check.take(refused('Section', 'Section is required', inClass()));
  if (!known) return undefined;
  const section = sections.find(className, sectionName);
  return check.take(
    section
      ? { value: section }
      : refused(
          'Section',
          `${quoted(sectionName)} is not a recognized section of class ${quoted(className)}`,
          inClass(),
        ),
  );
}

/** The guardian email of a row: lower-cased, or null for an empty cell. */
function guardianEmailOf(email: string): Checked<string | null> {
  if (email === '') return { value: null };
  if (email.length > EMAIL_LENGTH || !isEmail(email)) {
    return refused(
      'GuardianEmail',
      'GuardianEmail is not a valid email address',
      'Write it like name@example.com, or leave it empty.',
    );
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

  const check = new RowCheck();
  const student = check.take(personName('Name', name, 'Write the student’s name.'));
  const rollNumber = check.take(rollNumberOf(rollText));
  const section = sectionOf(sections, className, sectionName, check);
  const guardian = check.take(
    personName('GuardianName', guardianName, 'Write the parent or guardian’s name.'),
  );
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
            fix: 'Give each student in a section their own roll number.',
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
