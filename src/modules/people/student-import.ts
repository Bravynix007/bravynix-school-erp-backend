import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { message } from '../../common/i18n/messages.js';
import { isDuplicateOn, type TenantContext, type Tx } from '../../platform/database/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';
import { SectionDirectory } from '../academic-setup/index.js';
import { FeeAccounts } from '../fees/index.js';
import { csvFile } from './import.csv.js';
import type { ImportBatch, ImportKind, ImportScope, SavedRow } from './import.kind.js';
import { IMPORT_COUNTRY_CODE, problem, type RowProblem } from './import.rules.js';
import {
  checkStudentRow,
  SectionIndex,
  STUDENT_HEADER,
  STUDENT_SAMPLE,
  type ImportedStudent,
} from './student-import.rules.js';
import { StudentService, type NewStudent } from './student.service.js';

const ROLL_NUMBER = 'uq_placements_roll';
/** The relation every imported guardian has (3 Guardian). */
const IMPORT_RELATION = 3;

/** The student file (API design 10.8): each row is one student, added as STU-02 adds one. */
@Injectable()
export class StudentImport implements ImportKind<ImportedStudent> {
  readonly header = STUDENT_HEADER;

  constructor(
    private readonly students: StudentService,
    private readonly fees: FeeAccounts,
    private readonly sections: SectionDirectory,
  ) {}

  sample(): string {
    return csvFile(STUDENT_HEADER, STUDENT_SAMPLE);
  }

  tenantOf(context: InstitutionContext): Promise<TenantContext> {
    return Promise.resolve(context.tenant);
  }

  async batch(tx: Tx, { context, run, by }: ImportScope): Promise<ImportBatch<ImportedStudent>> {
    const index = new SectionIndex(await this.sections.openOf(tx, context.institutionId));
    // A student run always has its year: the database refuses one without.
    const academicYearId = run.academic_year_id!;
    return {
      check: (cells) => checkStudentRow(cells, index),
      // The classes the rows name are held in ID order before the first row is saved: every row takes its class lock
      // and holds it to the commit, so taking them in the order of the file could deadlock against STU-12, which takes
      // two in ID order (DDD 13.1).
      hold: (items) =>
        this.fees.holdClasses(
          tx,
          context.institutionId,
          academicYearId,
          items.map((student) => student.classId),
        ),
      save: async (student): Promise<SavedRow> => {
        const added = await this.students.addWithin(
          tx,
          by,
          context,
          newStudent(student, context.institutionId, academicYearId),
        );
        return {
          welcome: () => this.students.welcome(added),
          overCapacity: added.overCapacity,
        };
      },
    };
  }

  refusal(error: unknown): RowProblem | null {
    return studentRowProblem(error);
  }
}

/** The body of STU-02 that a row stands for: a student with one primary guardian and no mobile number of their own. */
function newStudent(
  student: ImportedStudent,
  institutionId: string,
  academicYearId: string,
): NewStudent {
  return {
    institutionId,
    firstName: student.firstName,
    lastName: student.lastName,
    mobile: null,
    enrolment: {
      academicYearId,
      classId: student.classId,
      sectionId: student.sectionId,
      rollNumber: student.rollNumber,
    },
    guardians: [
      {
        firstName: student.guardian.firstName,
        lastName: student.guardian.lastName,
        relation: IMPORT_RELATION,
        phone: { countryCode: IMPORT_COUNTRY_CODE, number: student.guardian.phone },
        email: student.guardian.email,
        isPrimary: true,
        isEmergencyContact: true,
      },
    ],
  };
}

const guardianEmailProblem = (text: string): RowProblem =>
  problem('GuardianEmail', text, 'Use another email for the guardian, or leave it empty.');

/** `ImportKind.refusal` for a student row. */
export function studentRowProblem(error: unknown): RowProblem | null {
  if (isDuplicateOn(error, ROLL_NUMBER)) {
    return problem(
      'RollNumber',
      'RollNumber is already used in this section',
      'Use a different roll number, or remove the row if this student is already added.',
    );
  }
  if (!(error instanceof AppException)) return null;
  switch (error.code) {
    case ErrorCode.ROLE_CONFLICT:
      return guardianEmailProblem(
        'GuardianEmail belongs to an account that cannot also be a parent',
      );
    case 'ACCOUNT_BLOCKED':
    case ErrorCode.INVALID_STATE:
    case ErrorCode.EMAIL_IN_USE:
      return guardianEmailProblem('GuardianEmail belongs to an account that cannot be linked');
    case ErrorCode.YEAR_NOT_ACTIVE:
      return problem(null, message(error.code), 'Choose an active academic year and start again.');
    case ErrorCode.INACTIVE_SECTION:
      return problem('Section', message(error.code), 'Open the section again, or choose another.');
    default:
      return null;
  }
}
