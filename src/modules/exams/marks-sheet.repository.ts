import { Injectable } from '@nestjs/common';
import type { Insertable, Selectable, Updateable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { MarksSheetLinesTable, MarksSheetsTable } from './exams.tables.js';

export type MarksSheetRow = Selectable<MarksSheetsTable>;
export type NewMarksSheet = Insertable<MarksSheetsTable>;
export type MarksSheetChanges = Updateable<MarksSheetsTable>;
export type MarksLineRow = Selectable<MarksSheetLinesTable>;
export type NewMarksLine = Insertable<MarksSheetLinesTable>;

/** Queries on `marks_sheets` and `marks_sheet_lines`; every one runs in the caller's transaction, under row-level security. */
@Injectable()
export class MarksSheetRepository {
  /** The paper's live sheet (Draft, Submitted or Locked; a Cancelled one frees the paper), `forUpdate` when it is to change. */
  findLive(tx: Tx, paperId: string, lock = false): Promise<MarksSheetRow | undefined> {
    const query = tx
      .selectFrom('marks_sheets')
      .selectAll()
      .where('exam_paper_id', '=', paperId)
      .where('sheet_status', '<>', 0);
    return (lock ? query.forUpdate() : query).executeTakeFirst();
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
