import { Injectable } from '@nestjs/common';
import type { Insertable, Selectable, Updateable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { MarksSheetLinesTable, MarksSheetsTable } from './exams.tables.js';

export type MarksSheetRow = Selectable<MarksSheetsTable>;
export type NewMarksSheet = Insertable<MarksSheetsTable>;
export type MarksSheetChanges = Updateable<MarksSheetsTable>;
export type MarksLineRow = Selectable<MarksSheetLinesTable>;
export type NewMarksLine = Insertable<MarksSheetLinesTable>;

/** A sheet in a list: with its paper's place and its exam, and how many students it marks and how many were Absent. */
export interface MarksSheetListRow extends MarksSheetRow {
  exam_id: string;
  exam_name: string;
  subject_id: string;
  section_id: string;
  exam_date: string;
  max_marks: number;
  passing_marks: number;
  line_count: string;
  absent_count: string;
}

/** Queries on `marks_sheets` and `marks_sheet_lines`; every one runs in the caller's transaction, under row-level security. */
@Injectable()
export class MarksSheetRepository {
  find(tx: Tx, id: string, lock = false): Promise<MarksSheetRow | undefined> {
    const query = tx.selectFrom('marks_sheets').selectAll().where('id', '=', id);
    return (lock ? query.forUpdate() : query).executeTakeFirst();
  }

  /**
   * The sheets of an Institution's year in one state, of the active papers of the year's active exams (one exam's when
   * named), the oldest submitted first and then by exam day, so "to verify" lists the longest waiting first.
   */
  list(
    tx: Tx,
    filter: { academicYearId: string; sheetStatus: number; examId?: string },
  ): Promise<MarksSheetListRow[]> {
    return this.summaries(tx)
      .where('s.academic_year_id', '=', filter.academicYearId)
      .where('s.sheet_status', '=', filter.sheetStatus)
      .$if(filter.examId !== undefined, (query) => query.where('e.id', '=', filter.examId!))
      .orderBy('s.submitted_at')
      .orderBy('p.exam_date')
      .orderBy('s.id')
      .execute() as Promise<MarksSheetListRow[]>;
  }

  /** One sheet of any state, a Cancelled one too, as a list shows it; `undefined` when its paper or exam is removed. */
  summaryOf(tx: Tx, id: string): Promise<MarksSheetListRow | undefined> {
    return this.summaries(tx).where('s.id', '=', id).executeTakeFirst() as Promise<
      MarksSheetListRow | undefined
    >;
  }

  /** The sheets with their paper and exam and the count of their lines, of the active papers of active exams. */
  private summaries(tx: Tx) {
    return tx
      .selectFrom('marks_sheets as s')
      .innerJoin('exam_papers as p', 'p.id', 's.exam_paper_id')
      .innerJoin('exams as e', 'e.id', 'p.exam_id')
      .selectAll('s')
      .select([
        'e.id as exam_id',
        'e.name as exam_name',
        'p.subject_id',
        'p.section_id',
        'p.exam_date',
        'p.max_marks',
        'p.passing_marks',
      ])
      .select((eb) => [
        eb
          .selectFrom('marks_sheet_lines as l')
          .select(eb.fn.countAll<string>().as('n'))
          .whereRef('l.marks_sheet_id', '=', 's.id')
          .as('line_count'),
        eb
          .selectFrom('marks_sheet_lines as l')
          .select(eb.fn.countAll<string>().as('n'))
          .whereRef('l.marks_sheet_id', '=', 's.id')
          .where('l.is_absent', '=', true)
          .as('absent_count'),
      ])
      .where('p.status', '=', 1)
      .where('e.status', '=', 1);
  }

  /** The paper's live sheet (Draft, Submitted or Locked; a Cancelled one frees the paper), `forUpdate` when it is to change. */
  findLive(tx: Tx, paperId: string, lock = false): Promise<MarksSheetRow | undefined> {
    const query = tx
      .selectFrom('marks_sheets')
      .selectAll()
      .where('exam_paper_id', '=', paperId)
      .where('sheet_status', '<>', 0);
    return (lock ? query.forUpdate() : query).executeTakeFirst();
  }

  /**
   * The exams and sections in which an enrolment has a mark on a live sheet (Draft, Submitted or Locked) of an active
   * paper of an active exam in the year, by exam day: what a student's live results are made of.
   */
  async markedSections(
    tx: Tx,
    enrolmentId: string,
    academicYearId: string,
  ): Promise<{ examId: string; sectionId: string }[]> {
    const rows = await tx
      .selectFrom('marks_sheet_lines as l')
      .innerJoin('marks_sheets as s', 's.id', 'l.marks_sheet_id')
      .innerJoin('exam_papers as p', 'p.id', 's.exam_paper_id')
      .innerJoin('exams as e', 'e.id', 'p.exam_id')
      .select(['e.id as examId', 'p.section_id as sectionId'])
      .distinct()
      .where('l.student_enrolment_id', '=', enrolmentId)
      .where('s.sheet_status', '<>', 0)
      .where('p.status', '=', 1)
      .where('e.status', '=', 1)
      .where('e.academic_year_id', '=', academicYearId)
      .execute();
    return rows;
  }

  /** The lines of a sheet, by student. */
  linesOf(tx: Tx, sheetId: string): Promise<MarksLineRow[]> {
    return tx
      .selectFrom('marks_sheet_lines')
      .selectAll()
      .where('marks_sheet_id', '=', sheetId)
      .orderBy('student_enrolment_id')
      .execute();
  }

  insert(tx: Tx, values: NewMarksSheet): Promise<MarksSheetRow> {
    return tx.insertInto('marks_sheets').values(values).returningAll().executeTakeFirstOrThrow();
  }

  update(tx: Tx, id: string, changes: MarksSheetChanges): Promise<MarksSheetRow> {
    return tx
      .updateTable('marks_sheets')
      .set(changes)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  /** Takes these students' lines off the sheet. */
  async removeLines(
    tx: Tx,
    sheetId: string,
    studentEnrolmentIds: readonly string[],
  ): Promise<void> {
    if (studentEnrolmentIds.length === 0) return;
    await tx
      .deleteFrom('marks_sheet_lines')
      .where('marks_sheet_id', '=', sheetId)
      .where('student_enrolment_id', 'in', [...studentEnrolmentIds])
      .execute();
  }

  /** Adds these lines, or changes the marks of a student who has one (the author of a changed line is `updatedBy`). */
  async saveLines(tx: Tx, lines: readonly NewMarksLine[], updatedBy: string): Promise<void> {
    if (lines.length === 0) return;
    await tx
      .insertInto('marks_sheet_lines')
      .values([...lines])
      .onConflict((conflict) =>
        conflict.columns(['marks_sheet_id', 'student_enrolment_id']).doUpdateSet((eb) => ({
          obtained_marks: eb.ref('excluded.obtained_marks'),
          is_absent: eb.ref('excluded.is_absent'),
          remarks: eb.ref('excluded.remarks'),
          updated_by: updatedBy,
        })),
      )
      .execute();
  }
}
