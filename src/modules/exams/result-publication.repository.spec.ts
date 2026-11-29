import { sqlRecorder } from '../../../test/support/sql-recorder.js';
import { ResultPublicationRepository } from './result-publication.repository.js';

const repository = new ResultPublicationRepository();

describe('ResultPublicationRepository', () => {
  it('finds a publication by its ID, locking it only when it will change', async () => {
    const plain = sqlRecorder();
    await repository.find(plain.tx, 'publication-1');
    expect(plain.queries[0]!.sql).toContain('"id" = $1');
    expect(plain.queries[0]!.sql).not.toContain('for update');
    const locked = sqlRecorder();
    await repository.find(locked.tx, 'publication-1', true);
    expect(locked.queries[0]!.sql).toMatch(/for update$/);
  });

  it('finds the live publication of an exam for a section, which a withdrawn one is not', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.findLive(tx, 'exam-1', 'section-1');
    expect(queries[0]!.sql).toContain(
      '"exam_id" = $1 and "section_id" = $2 and "publication_status" = $3',
    );
    expect(queries[0]!.parameters).toEqual(['exam-1', 'section-1', 1]);
  });

  it('reads the frozen results of an enrolment from the live publications of the year, by exam day', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.publishedOf(tx, 'enrolment-1', 'year-1');
    expect(queries[0]!.sql).toContain('"r"."student_enrolment_id" = $1');
    expect(queries[0]!.sql).toContain('"p"."academic_year_id" = $2');
    expect(queries[0]!.sql).toContain('"p"."publication_status" = $3');
    expect(queries[0]!.sql).toContain('order by "e"."start_date", "e"."name", "p"."published_at"');
    expect(queries[0]!.parameters).toEqual(['enrolment-1', 'year-1', 1]);
  });

  it('inserts a publication and its frozen results, writing no result for none', async () => {
    const insert = sqlRecorder([[{ id: 'publication-1' }]]);
    await repository.insert(insert.tx, {
      society_id: 's',
      institution_id: 'i',
      academic_year_id: 'y',
      exam_id: 'e',
      section_id: 'c',
      published_by: 'u',
      total_students: 2,
      passed_students: 1,
      class_average_percentage: 61.5,
    });
    expect(insert.queries[0]!.sql).toContain('insert into "result_publications"');
    const none = sqlRecorder();
    await repository.insertResults(none.tx, []);
    expect(none.queries).toHaveLength(0);
    const some = sqlRecorder();
    await repository.insertResults(some.tx, [
      {
        result_publication_id: 'publication-1',
        student_enrolment_id: 'enrolment-1',
        society_id: 's',
        institution_id: 'i',
        total_obtained: 135.5,
        total_max: 150,
        percentage: 90.33,
        grade_name: 'A1',
        is_passed: true,
        subject_results: '[]',
      },
    ]);
    expect(some.queries[0]!.sql).toContain('insert into "published_results"');
  });

  it('withdraws a publication with the stamps of the withdrawal, and its status', async () => {
    const { tx, queries } = sqlRecorder([[{ id: 'publication-1' }]]);
    const at = new Date('2026-09-02T05:00:00.000Z');
    await repository.withdraw(tx, 'publication-1', {
      withdrawnAt: at,
      withdrawnBy: 'user-1',
      reason: 'Wrong marks',
    });
    const { sql, parameters } = queries[0]!;
    expect(sql).toContain('update "result_publications" set "publication_status" = $1');
    expect(sql).toContain('"withdrawn_at" = $2');
    expect(parameters).toEqual([0, at, 'user-1', 'Wrong marks', 'publication-1']);
  });
});
