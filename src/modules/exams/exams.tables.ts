import type { ColumnType, Generated } from 'kysely';

/**
 * Kysely types of the Exams tables (DDD 9.7). A business module adds its tables to `Database` here, so the platform
 * layer never imports a module (SDD 9.3 rule 2).
 */
declare module '../../platform/database/schema.js' {
  interface Database {
    grade_bands: GradeBandsTable;
    exams: ExamsTable;
    exam_papers: ExamPapersTable;
    marks_sheets: MarksSheetsTable;
    marks_sheet_lines: MarksSheetLinesTable;
    result_publications: ResultPublicationsTable;
    published_results: PublishedResultsTable;
  }
}

/**
 * One grade of an Institution, a range of percentages with both ends included. Percentages and the grade point are
 * numeric, read back as exact decimal strings (`"90.99"`) and written as numbers. Deactivated (`status` 0), never
 * deleted.
 */
export interface GradeBandsTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  updated_at: ColumnType<Date, never, Date>;
  updated_by: string | null;
  version: Generated<number>;
  /** 1 active, 0 deactivated. */
  status: Generated<number>;
  society_id: string;
  institution_id: string;
  /** Unique among the Institution's active bands, any letter case. */
  name: string;
  min_percentage: ColumnType<string, number, number>;
  max_percentage: ColumnType<string, number, number>;
  grade_point: ColumnType<string | null, number | null, number | null>;
  description: string | null;
}

/**
 * One exam of an Institution's academic year, such as "Unit Test 1". The dates are calendar days (`YYYY-MM-DD`).
 * Deactivated (`status` 0), never deleted.
 */
export interface ExamsTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  updated_at: ColumnType<Date, never, Date>;
  updated_by: string | null;
  version: Generated<number>;
  /** 1 active, 0 deactivated. */
  status: Generated<number>;
  society_id: string;
  institution_id: string;
  academic_year_id: string;
  /** Unique among the year's active exams, any letter case. */
  name: string;
  /** 1 Unit test, 2 Mid term, 3 Final, 4 Quarterly, 5 Half yearly, 6 Annual (PRD 11.4). */
  exam_type: number;
  start_date: string;
  end_date: string;
  /** When the datesheet was published to the sections (EXM-09), and by whom; both empty until then. */
  datesheet_published_at: Date | null;
  datesheet_published_by: string | null;
}

/**
 * One paper of an exam: a subject sat by a section on a day, from a time to a time (`HH:MM:SS`). Both people are
 * optional and belong to the Institution. Deactivated (`status` 0), never deleted.
 */
export interface ExamPapersTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  updated_at: ColumnType<Date, never, Date>;
  updated_by: string | null;
  version: Generated<number>;
  /** 1 active, 0 deactivated. */
  status: Generated<number>;
  society_id: string;
  institution_id: string;
  academic_year_id: string;
  exam_id: string;
  section_id: string;
  subject_id: string;
  exam_date: string;
  start_time: string;
  end_time: string;
  room_name: string | null;
  /** 1 to 1,000. */
  max_marks: Generated<number>;
  /** 0 up to `max_marks`. */
  passing_marks: Generated<number>;
  subject_teacher_staff_member_id: string | null;
  invigilator_staff_member_id: string | null;
}

/**
 * The marks of one paper and its life: 0 Cancelled, 1 Draft, 2 Submitted, 3 Locked (DDD 9.7). A paper has at most one
 * live sheet. The stamps of a step are set exactly when the sheet has passed it; `locked_by` is "Verified By". Never
 * deleted.
 */
export interface MarksSheetsTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  updated_at: ColumnType<Date, never, Date>;
  updated_by: string | null;
  version: Generated<number>;
  society_id: string;
  institution_id: string;
  academic_year_id: string;
  exam_paper_id: string;
  entered_by_staff_member_id: string | null;
  sheet_status: Generated<number>;
  submitted_at: Date | null;
  submitted_by: string | null;
  locked_at: Date | null;
  locked_by: string | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
}

/**
 * One student's mark on a sheet: marks (numeric(6,2), up to 9,999.99; the API takes 0 to 1,000, the most a paper is marked out of, an exact decimal string when read), or Absent with
 * none. The lines of a Draft or Submitted sheet are replaced as a set.
 */
export interface MarksSheetLinesTable {
  marks_sheet_id: string;
  student_enrolment_id: string;
  society_id: string;
  institution_id: string;
  obtained_marks: ColumnType<string | null, number | null, number | null>;
  is_absent: boolean;
  remarks: string | null;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  updated_at: ColumnType<Date, never, Date>;
  updated_by: string | null;
}

/**
 * The publishing of one exam's result for one section: 1 Published, 0 Withdrawn (DDD 9.7). A withdrawn row stays as
 * history and a re-publish adds a new one; a section has at most one live publication of an exam. Never deleted.
 */
export interface ResultPublicationsTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  society_id: string;
  institution_id: string;
  academic_year_id: string;
  exam_id: string;
  section_id: string;
  publication_status: Generated<number>;
  published_at: ColumnType<Date, Date | undefined, never>;
  published_by: string;
  withdrawn_at: Date | null;
  withdrawn_by: string | null;
  withdraw_reason: string | null;
  total_students: number;
  passed_students: number;
  class_average_percentage: ColumnType<string | null, number | null, never>;
}

/**
 * One student's result frozen when the publication was made: what a report card shows, so that a later change to the
 * grade bands or the marks never alters it. `subject_results` holds one element per paper (see
 * `result-publication.rules.ts`). Written once, never changed or deleted.
 */
export interface PublishedResultsTable {
  result_publication_id: string;
  student_enrolment_id: string;
  society_id: string;
  institution_id: string;
  total_obtained: ColumnType<string, number, never>;
  total_max: number;
  percentage: ColumnType<string, number, never>;
  grade_name: string | null;
  is_passed: boolean;
  subject_results: ColumnType<unknown, string, never>;
  created_at: ColumnType<Date, Date | undefined, never>;
}
