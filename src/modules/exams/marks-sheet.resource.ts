import {
  authorOf,
  authorStamps,
  type AuthorRef,
  type AuthorStamps,
} from '../../common/http/author-stamps.js';
import { decimalOf } from './grade-band.rules.js';
import type { ExamStudent } from './exam-people.js';
import type { ExamPaperRow } from './exam-paper.repository.js';
import type { MarksLineRow, MarksSheetRow } from './marks-sheet.repository.js';

/** One student's mark on a sheet (API design 10.14). */
export interface MarksLineResource extends AuthorStamps {
  studentEnrolmentId: string;
  isAbsent: boolean;
  /** Two decimals at most; `null` exactly when absent. */
  obtainedMarks: number | null;
  remarks: string | null;
}

/** A student on the paper's roll that day, to mark. */
export interface RosterStudentResource {
  studentEnrolmentId: string;
  studentId: string;
  rollNumber: string;
  firstName: string;
  lastName: string | null;
}

/** The sheet itself: its state and who took each step. */
export interface MarksSheetInfo extends AuthorStamps {
  id: string;
  version: number;
  /** 1 Draft, 2 Submitted, 3 Locked. */
  sheetStatus: number;
  enteredBy: { id: string; displayName: string } | null;
  submittedAt: string | null;
  submittedBy: AuthorRef | null;
  lockedAt: string | null;
  /** "Verified By". */
  lockedBy: AuthorRef | null;
}

/** What the paper says about its marks: the scale the sheet is marked on. */
export interface SheetPaperResource {
  id: string;
  examId: string;
  sectionId: string;
  /** The day the roll is taken from (`YYYY-MM-DD`). */
  examDate: string;
  maxMarks: number;
  passingMarks: number;
}

/**
 * A paper's marks sheet with its roll (EXM-11, EXM-12). `sheet` is `null` until the first save; then `lines` is empty
 * and every student of `roster` is still to be marked.
 */
export interface MarksSheetResource {
  sheet: MarksSheetInfo | null;
  paper: SheetPaperResource;
  roster: RosterStudentResource[];
  lines: MarksLineResource[];
}

function stampOf(at: Date | null, by: string | null, people: ReadonlyMap<string, AuthorRef>) {
  return at === null ? null : authorOf(by, people);
}

export function marksSheetResource(
  paper: ExamPaperRow,
  sheet: MarksSheetRow | undefined,
  lines: readonly MarksLineRow[],
  roster: readonly ExamStudent[],
  staff: ReadonlyMap<string, string>,
  people: ReadonlyMap<string, AuthorRef>,
): MarksSheetResource {
  return {
    sheet: sheet
      ? {
          id: sheet.id,
          version: sheet.version,
          sheetStatus: sheet.sheet_status,
          enteredBy:
            sheet.entered_by_staff_member_id === null
              ? null
              : {
                  id: sheet.entered_by_staff_member_id,
                  displayName: staff.get(sheet.entered_by_staff_member_id) ?? '',
                },
          submittedAt: sheet.submitted_at?.toISOString() ?? null,
          submittedBy: stampOf(sheet.submitted_at, sheet.submitted_by, people),
          lockedAt: sheet.locked_at?.toISOString() ?? null,
          lockedBy: stampOf(sheet.locked_at, sheet.locked_by, people),
          ...authorStamps(sheet, people),
        }
      : null,
    paper: {
      id: paper.id,
      examId: paper.exam_id,
      sectionId: paper.section_id,
      examDate: paper.exam_date,
      maxMarks: paper.max_marks,
      passingMarks: paper.passing_marks,
    },
    roster: roster.map(({ studentEnrolmentId, studentId, rollNumber, firstName, lastName }) => ({
      studentEnrolmentId,
      studentId,
      rollNumber,
      firstName,
      lastName,
    })),
    lines: lines.map((line) => ({
      studentEnrolmentId: line.student_enrolment_id,
      isAbsent: line.is_absent,
      obtainedMarks: decimalOf(line.obtained_marks),
      remarks: line.remarks,
      ...authorStamps(line, people),
    })),
  };
}
