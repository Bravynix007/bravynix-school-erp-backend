import { Injectable } from '@nestjs/common';
import type { Insertable, Selectable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { PublishedResultsTable, ResultPublicationsTable } from './exams.tables.js';

export type ResultPublicationRow = Selectable<ResultPublicationsTable>;
export type NewResultPublication = Insertable<ResultPublicationsTable>;
export type NewPublishedResult = Insertable<PublishedResultsTable>;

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
