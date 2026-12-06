import { Injectable } from '@nestjs/common';
import { sql, type Insertable, type Selectable, type Updateable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { FeeReceiptsTable } from './fees.tables.js';

export type FeeReceiptRow = Selectable<FeeReceiptsTable>;
export type NewFeeReceipt = Insertable<FeeReceiptsTable>;
export type FeeReceiptChanges = Updateable<FeeReceiptsTable>;

/** Queries on `fee_receipts`, in the caller's transaction. A receipt is only ever added and cancelled, never edited. */
@Injectable()
export class FeeReceiptRepository {
  /** One receipt, without a lock (a read), or held for the change when `lock` is true. */
  find(tx: Tx, id: string, lock = false): Promise<FeeReceiptRow | undefined> {
    const query = tx.selectFrom('fee_receipts').selectAll().where('id', '=', id);
    return (lock ? query.forUpdate() : query).executeTakeFirst();
  }

  /**
   * The year label the first receipt of the academic year was numbered under (`2026-27`), cancelled or not, read from
   * its number (`<code>/<label>/<6 digits>`: the part before the last slash, whatever the receipt was written by);
   * undefined while the year has no receipt. A year keeps it, so a later edit of the year's dates cannot move its receipts to
   * another counter. The lookup runs on `uq_fee_receipts_seq` (institution, year, sequence).
   */
  async labelOf(
    tx: Tx,
    institutionId: string,
    academicYearId: string,
  ): Promise<string | undefined> {
    const row = await tx
      .selectFrom('fee_receipts')
      .select(sql<string>`reverse(split_part(reverse(receipt_no), '/', 2))`.as('label'))
      .where('institution_id', '=', institutionId)
      .where('academic_year_id', '=', academicYearId)
      .orderBy('receipt_seq')
      .limit(1)
      .executeTakeFirst();
    return row?.label;
  }

  insert(tx: Tx, values: NewFeeReceipt): Promise<FeeReceiptRow> {
    return tx.insertInto('fee_receipts').values(values).returningAll().executeTakeFirstOrThrow();
  }

  update(tx: Tx, id: string, changes: FeeReceiptChanges): Promise<FeeReceiptRow> {
    return tx
      .updateTable('fee_receipts')
      .set(changes)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }
}
