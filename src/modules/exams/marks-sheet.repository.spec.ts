import { sqlRecorder } from '../../../test/support/sql-recorder.js';
import { MarksSheetRepository } from './marks-sheet.repository.js';

const repository = new MarksSheetRepository();

describe('MarksSheetRepository', () => {
  it('finds the live sheet of a paper, which a Cancelled one is not, locking only when it will change', async () => {
    const plain = sqlRecorder();
    await repository.findLive(plain.tx, 'paper-1');
    expect(plain.queries[0]!.sql).toContain('"exam_paper_id" = $1 and "sheet_status" <> $2');
    expect(plain.queries[0]!.parameters).toEqual(['paper-1', 0]);
    expect(plain.queries[0]!.sql).not.toContain('for update');
    const locked = sqlRecorder();
    await repository.findLive(locked.tx, 'paper-1', true);
    expect(locked.queries[0]!.sql).toMatch(/for update$/);
  });

  it('lists the exams and sections where an enrolment has a mark on a live sheet of the year', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.markedSections(tx, 'enrolment-1', 'year-1');
    expect(queries[0]!.sql).toContain('select distinct');
    expect(queries[0]!.sql).toContain('"l"."student_enrolment_id" = $1');
    expect(queries[0]!.sql).toContain('"s"."sheet_status" <> $2');
    expect(queries[0]!.sql).toContain('"e"."academic_year_id" = $5');
    expect(queries[0]!.parameters).toEqual(['enrolment-1', 0, 1, 1, 'year-1']);
  });

  it('lists the lines of a sheet by student', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.linesOf(tx, 'sheet-1');
    expect(queries[0]!.sql).toContain('"marks_sheet_id" = $1');
    expect(queries[0]!.sql).toMatch(/order by "student_enrolment_id"$/);
  });

  it('removes only the lines it is told to, and nothing for an empty list', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.removeLines(tx, 'sheet-1', []);
    expect(queries).toHaveLength(0);
    await repository.removeLines(tx, 'sheet-1', ['enrolment-1', 'enrolment-2']);
    expect(queries[0]!.sql).toContain('delete from "marks_sheet_lines"');
    expect(queries[0]!.sql).toContain('"student_enrolment_id" in ($2, $3)');
    expect(queries[0]!.parameters).toEqual(['sheet-1', 'enrolment-1', 'enrolment-2']);
  });

  it('saves lines as an upsert on the sheet and student, writing nothing for none', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.saveLines(tx, [], 'person-1');
    expect(queries).toHaveLength(0);
    await repository.saveLines(
      tx,
      [
        {
          marks_sheet_id: 'sheet-1',
          student_enrolment_id: 'enrolment-1',
          society_id: 'society-1',
          institution_id: 'inst-1',
          obtained_marks: 40,
          is_absent: false,
          remarks: null,
        },
      ],
      'person-1',
    );
    const { sql } = queries[0]!;
    expect(sql).toContain('on conflict ("marks_sheet_id", "student_enrolment_id") do update set');
    expect(sql).toContain('"obtained_marks" = "excluded"."obtained_marks"');
    expect(sql).toContain('"updated_by" = $');
  });

  it('inserts and updates a sheet by its own row', async () => {
    const insert = sqlRecorder([[{ id: 'sheet-1' }]]);
    await repository.insert(insert.tx, {
      society_id: 's',
      institution_id: 'i',
      academic_year_id: 'y',
      exam_paper_id: 'p',
      entered_by_staff_member_id: null,
    });
    expect(insert.queries[0]!.sql).toContain('insert into "marks_sheets"');
    const update = sqlRecorder([[{ id: 'sheet-1' }]]);
    await repository.update(update.tx, 'sheet-1', { updated_by: 'person-1' });
    expect(update.queries[0]!.sql).toContain('update "marks_sheets" set');
    expect(update.queries[0]!.sql).toContain('where "id" = $');
  });
});

describe('MarksSheetRepository.find and list', () => {
  it('finds a sheet by its ID, locking only when it will change', async () => {
    const plain = sqlRecorder();
    await repository.find(plain.tx, 'sheet-1');
    expect(plain.queries[0]!.sql).toContain('"id" = $1');
    expect(plain.queries[0]!.sql).not.toContain('for update');
    const locked = sqlRecorder();
    await repository.find(locked.tx, 'sheet-1', true);
    expect(locked.queries[0]!.sql).toMatch(/for update$/);
  });

  it('lists a year’s sheets in a state of active papers of active exams, longest-waiting first', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.list(tx, { academicYearId: 'year-1', sheetStatus: 2 });
    const { sql, parameters } = queries[0]!;
    expect(sql).toContain('"p"."status" = $2');
    expect(sql).toContain('"e"."status" = $3');
    expect(sql).toContain('"s"."academic_year_id" = $4');
    expect(sql).toContain('"s"."sheet_status" = $5');
    expect(sql).not.toContain('"e"."id" = $6');
    expect(parameters).toEqual([true, 1, 1, 'year-1', 2]);
    expect(sql).toMatch(/order by "s"."submitted_at", "p"."exam_date", "s"."id"$/);
    expect(sql).toContain('"line_count"');
    expect(sql).toContain('"absent_count"');
  });

  it('narrows to one exam when it is named', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.list(tx, { academicYearId: 'year-1', sheetStatus: 1, examId: 'exam-1' });
    expect(queries[0]!.sql).toContain('"e"."id" = $6');
    expect(queries[0]!.parameters).toEqual([true, 1, 1, 'year-1', 1, 'exam-1']);
  });

  it('reads one sheet of any state, still of an active paper of an active exam', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.summaryOf(tx, 'sheet-1');
    const { sql, parameters } = queries[0]!;
    expect(sql).toContain('"s"."id" = $4');
    expect(sql).not.toContain('"s"."sheet_status"');
    expect(sql).toContain('"p"."status" = $2');
    expect(sql).toContain('"e"."status" = $3');
    expect(parameters).toEqual([true, 1, 1, 'sheet-1']);
    expect(sql).toContain('"line_count"');
  });
});
