import { Injectable } from '@nestjs/common';
import type { Insertable, Selectable, Updateable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { FeeReceiptSettingsTable } from './fees.tables.js';

export type FeeReceiptSettingsRow = Selectable<FeeReceiptSettingsTable>;

/** Queries on `fee_receipt_settings`, in the caller's transaction. An Institution has at most one row. */
@Injectable()
export class FeeReceiptSettingsRepository {
  /** The Institution's choice, held for the change when `lock` is true; undefined until it saves one. */
  find(tx: Tx, institutionId: string, lock = false): Promise<FeeReceiptSettingsRow | undefined> {
    const query = tx
      .selectFrom('fee_receipt_settings')
      .selectAll()
      .where('institution_id', '=', institutionId);
    return (lock ? query.forUpdate() : query).executeTakeFirst();
  }

  /** The first choice of an Institution; undefined when another request has just saved one. */
  insert(
    tx: Tx,
    values: Insertable<FeeReceiptSettingsTable>,
  ): Promise<FeeReceiptSettingsRow | undefined> {
    return tx
      .insertInto('fee_receipt_settings')
      .values(values)
      .onConflict((conflict) => conflict.column('institution_id').doNothing())
      .returningAll()
      .executeTakeFirst();
  }

  update(
    tx: Tx,
    id: string,
    changes: Updateable<FeeReceiptSettingsTable>,
  ): Promise<FeeReceiptSettingsRow> {
    return tx
      .updateTable('fee_receipt_settings')
      .set(changes)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }
}
