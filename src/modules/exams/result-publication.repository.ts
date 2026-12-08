import { Injectable } from '@nestjs/common';
import type { Insertable, Selectable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { PublishedResultsTable, ResultPublicationsTable } from './exams.tables.js';

export type ResultPublicationRow = Selectable<ResultPublicationsTable>;
export type NewResultPublication = Insertable<ResultPublicationsTable>;
export type NewPublishedResult = Insertable<PublishedResultsTable>;

/** A published result of one student with the exam and the publication it belongs to: one card of EXM-23. */
export interface PublishedCardRow {
  publication_id: string;
  section_id: string;
  published_at: Date;
  exam_id: string;
  exam_name: string;
  exam_type: number;
  start_date: string;
  total_obtained: string;
  total_max: number;
  percentage: string;
  grade_name: string | null;
  is_passed: boolean;
  subject_results: unknown;
}

/** A live publication of a section's result with its exam: a line of the teacher's home screen (API design 10.27). */
export interface RecentPublicationRow {
  publication_id: string;
  section_id: string;
  published_at: Date;
  exam_id: string;
  exam_name: string;
  exam_type: number;
  total_students: number;
  passed_students: number;
  class_average_percentage: string | null;
}

/** What a withdrawal writes. */
export interface Withdrawal {
  withdrawnAt: Date;
  withdrawnBy: string;
  reason: string;
}

/** Queries on `result_publications` and `published_results`; every one runs in the caller's transaction, under row-level security. */
@Injectable()
export class ResultPublicationRepository {
  find(tx: Tx, id: string, lock = false): Promise<ResultPublicationRow | undefined> {
    const query = tx.selectFrom('result_publications').selectAll().where('id', '=', id);
    return (lock ? query.forUpdate() : query).executeTakeFirst();
  }

  /** The section's live (Published) publication of the exam, if there is one. */
  findLive(tx: Tx, examId: string, sectionId: string): Promise<ResultPublicationRow | undefined> {
    return tx
      .selectFrom('result_publications')
      .selectAll()
      .where('exam_id', '=', examId)
      .where('section_id', '=', sectionId)
      .where('publication_status', '=', 1)
      .executeTakeFirst();
  }

  /**
   * The frozen results of an enrolment from the live publications of the year, by the day the exam starts. A withdrawn
   * publication has none: it is no longer a result.
   */
  publishedOf(tx: Tx, enrolmentId: string, academicYearId: string): Promise<PublishedCardRow[]> {
    return tx
      .selectFrom('published_results as r')
      .innerJoin('result_publications as p', 'p.id', 'r.result_publication_id')
      .innerJoin('exams as e', 'e.id', 'p.exam_id')
      .select([
        'p.id as publication_id',
        'p.section_id',
        'p.published_at',
        'e.id as exam_id',
        'e.name as exam_name',
        'e.exam_type',
        'e.start_date',
        'r.total_obtained',
        'r.total_max',
        'r.percentage',
        'r.grade_name',
        'r.is_passed',
        'r.subject_results',
      ])
      .where('r.student_enrolment_id', '=', enrolmentId)
      .where('p.academic_year_id', '=', academicYearId)
      .where('p.publication_status', '=', 1)
      .orderBy('e.start_date')
      .orderBy('e.name')
      .orderBy('p.published_at')
      .execute();
  }

  /** The latest live publications of these sections in the year, newest first. */
  async recentOf(
    tx: Tx,
    sectionIds: readonly string[],
    academicYearId: string,
    limit: number,
  ): Promise<RecentPublicationRow[]> {
    if (sectionIds.length === 0) return [];
    return tx
      .selectFrom('result_publications as p')
      .innerJoin('exams as e', 'e.id', 'p.exam_id')
      .select([
        'p.id as publication_id',
        'p.section_id',
        'p.published_at',
        'e.id as exam_id',
        'e.name as exam_name',
        'e.exam_type',
        'p.total_students',
        'p.passed_students',
        'p.class_average_percentage',
      ])
      .where('p.section_id', 'in', sectionIds)
      .where('p.academic_year_id', '=', academicYearId)
      .where('p.publication_status', '=', 1)
      .orderBy('p.published_at', 'desc')
      .orderBy('p.id')
      .limit(limit)
      .execute();
  }

  insert(tx: Tx, values: NewResultPublication): Promise<ResultPublicationRow> {
    return tx
      .insertInto('result_publications')
      .values(values)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async insertResults(tx: Tx, rows: readonly NewPublishedResult[]): Promise<void> {
    if (rows.length === 0) return;
    await tx
      .insertInto('published_results')
      .values([...rows])
      .execute();
  }

  /** Withdraws a Published publication; the stamps are the ones `ck_result_publications_withdrawn` asks for. */
  withdraw(tx: Tx, id: string, withdrawal: Withdrawal): Promise<ResultPublicationRow> {
    return tx
      .updateTable('result_publications')
      .set({
        publication_status: 0,
        withdrawn_at: withdrawal.withdrawnAt,
        withdrawn_by: withdrawal.withdrawnBy,
        withdraw_reason: withdrawal.reason,
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }
}
