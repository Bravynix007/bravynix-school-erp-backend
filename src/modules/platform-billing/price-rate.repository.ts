import { Injectable } from '@nestjs/common';
import { sql, type Insertable, type Selectable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { InstitutionPriceRatesTable } from './billing.tables.js';

export type PriceRateRow = Selectable<InstitutionPriceRatesTable>;
export type NewPriceRate = Insertable<InstitutionPriceRatesTable>;

/**
 * Queries on `institution_price_rates`; every one runs in the caller's transaction, under row-level security. Only the
 * rates that stand are read: a removed one is kept for the dues and audit entries that name it, and shown nowhere.
 */
@Injectable()
export class PriceRateRepository {
  insert(tx: Tx, values: NewPriceRate): Promise<PriceRateRow> {
    return tx
      .insertInto('institution_price_rates')
      .values(values)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  /** Every rate of the Institution, the one that starts latest first. */
  history(tx: Tx, institutionId: string): Promise<PriceRateRow[]> {
    return tx
      .selectFrom('institution_price_rates')
      .selectAll()
      .where('institution_id', '=', institutionId)
      .where('removed_at', 'is', null)
      .orderBy('effective_from_date', 'desc')
      .execute();
  }

  /** Every rate of these Institutions that the caller may read; none for no Institutions. */
  ofInstitutions(tx: Tx, institutionIds: readonly string[]): Promise<PriceRateRow[]> {
    if (institutionIds.length === 0) return Promise.resolve([]);
    return tx
      .selectFrom('institution_price_rates')
      .selectAll()
      .where('institution_id', 'in', institutionIds)
      .where('removed_at', 'is', null)
      .execute();
  }

  /** One rate of this Institution. */
  find(tx: Tx, institutionId: string, rateId: string): Promise<PriceRateRow | undefined> {
    return tx
      .selectFrom('institution_price_rates')
      .selectAll()
      .where('id', '=', rateId)
      .where('institution_id', '=', institutionId)
      .where('removed_at', 'is', null)
      .executeTakeFirst();
  }

  async remove(tx: Tx, rateId: string, removedBy: string, removedAt: Date): Promise<void> {
    await tx
      .updateTable('institution_price_rates')
      .set({ removed_at: removedAt, removed_by: removedBy })
      .where('id', '=', rateId)
      .execute();
  }

  /**
   * Held until the transaction ends by whoever removes a rate or works a due out from one, so neither happens in the
   * middle of the other. Taken before the rates are read.
   */
  async lock(tx: Tx, institutionId: string): Promise<void> {
    await sql`
      select pg_advisory_xact_lock(hashtextextended(${`price_rates:${institutionId}`}, 0))
    `.execute(tx);
  }
}
