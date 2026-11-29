import {
  authorOf,
  authorStamps,
  type AuthorRef,
  type AuthorStamps,
} from '../../common/http/author-stamps.js';
import { decimalOf } from './grade-band.rules.js';
import type { ExamStudent } from './exam-people.js';
import type { ExamPaperRow } from './exam-paper.repository.js';
import type { MarksLineRow, MarksSheetListRow, MarksSheetRow } from './marks-sheet.repository.js';

/** One student's mark on a sheet (API design 10.14). */
export interface MarksLineResource extends AuthorStamps {
  studentEnrolmentId: string;
  isAbsent: boolean;
  /** Two decimals at most; `null` exactly when absent. */
  obtainedMarks: number | null;
  remarks: string | null;
}

/** The sheet itself: its state and who took each step. */
export interface MarksSheetInfo extends AuthorStamps {
  id: string;
  version: number;
  /** 1 Draft, 2 Submitted, 3 Locked; 0 Cancelled in the answer to the cancelling (EXM-16). */
  sheetStatus: number;
  enteredBy: { id: string; displayName: string } | null;
  submittedAt: string | null;
  submittedBy: AuthorRef | null;
  lockedAt: string | null;
  /** "Verified By". */
  lockedBy: AuthorRef | null;
  cancelledAt: string | null;
  cancelledBy: AuthorRef | null;
  cancelReason: string | null;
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
  roster: ExamStudent[];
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
          cancelledAt: sheet.cancelled_at?.toISOString() ?? null,
          cancelledBy: stampOf(sheet.cancelled_at, sheet.cancelled_by, people),
          cancelReason: sheet.cancel_reason,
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
    roster: [...roster],
    lines: lines.map((line) => ({
      studentEnrolmentId: line.student_enrolment_id,
      isAbsent: line.is_absent,
      obtainedMarks: decimalOf(line.obtained_marks),
      remarks: line.remarks,
      ...authorStamps(line, people),
    })),
  };
}

/** What a list of sheets says about each: the paper it marks, where it stands and how many students it holds (EXM-17). */
export interface MarksSheetSummary {
  id: string;
  version: number;
  institutionId: string;
  /** 1 Draft, 2 Submitted, 3 Locked. */
  sheetStatus: number;
  exam: { id: string; name: string };
  paper: {
    id: string;
    subject: { id: string; name: string };
    sectionId: string;
    sectionName: string | null;
    className: string | null;
    examDate: string;
    maxMarks: number;
    passingMarks: number;
  };
  enteredBy: { id: string; displayName: string } | null;
  submittedAt: string | null;
  submittedBy: AuthorRef | null;
  /** Students with a line, marks or Absent, and how many of those were Absent. */
  studentCount: number;
  absentCount: number;
}

/** The names a list of sheets is shown with. */
export interface SheetNames {
  subjects: ReadonlyMap<string, string>;
  staff: ReadonlyMap<string, string>;
  sections: ReadonlyMap<string, { displayName: string; className: string }>;
}

export function marksSheetSummary(
  row: MarksSheetListRow,
  names: SheetNames,
  people: ReadonlyMap<string, AuthorRef>,
): MarksSheetSummary {
  const section = names.sections.get(row.section_id);
  return {
    id: row.id,
    version: row.version,
    institutionId: row.institution_id,
    sheetStatus: row.sheet_status,
    exam: { id: row.exam_id, name: row.exam_name },
    paper: {
      id: row.exam_paper_id,
      subject: { id: row.subject_id, name: names.subjects.get(row.subject_id) ?? '' },
      sectionId: row.section_id,
      sectionName: section?.displayName ?? null,
      className: section?.className ?? null,
      examDate: row.exam_date,
      maxMarks: row.max_marks,
      passingMarks: row.passing_marks,
    },
    enteredBy:
      row.entered_by_staff_member_id === null
        ? null
        : {
            id: row.entered_by_staff_member_id,
            displayName: names.staff.get(row.entered_by_staff_member_id) ?? '',
          },
    submittedAt: row.submitted_at?.toISOString() ?? null,
    submittedBy: stampOf(row.submitted_at, row.submitted_by, people),
    studentCount: Number(row.line_count),
    absentCount: Number(row.absent_count),
  };
}

/** One paper's mark of a student, and the sheet that holds it (EXM-18). */
export interface StudentPaperMark {
  examPaperId: string;
  marksSheet: { id: string; version: number; sheetStatus: number };
  isAbsent: boolean;
  obtainedMarks: number | null;
  remarks: string | null;
}

/** What saving one student's marks answers: the papers it named, as they now stand (EXM-18). */
export interface StudentMarksResource {
  examId: string;
  studentId: string;
  marks: StudentPaperMark[];
}
