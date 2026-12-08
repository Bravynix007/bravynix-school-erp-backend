import { Injectable } from '@nestjs/common';
import type { Insertable, Selectable, Updateable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { AdBannersTable } from './ads.tables.js';

export type AdBannerRow = Selectable<AdBannersTable>;
export type NewAdBanner = Insertable<AdBannersTable>;
export type AdBannerChanges = Updateable<AdBannersTable>;

/** Queries on `ad_banners`; each runs in the caller's transaction, under row-level security. */
@Injectable()
export class AdBannerRepository {
  /** The active banners the caller can read, in the order they are shown, optionally of one Institution and the Society. */
  list(tx: Tx, institutionId: string | undefined): Promise<AdBannerRow[]> {
    return tx
      .selectFrom('ad_banners')
      .selectAll()
      .where('status', '=', 1)
      .$if(institutionId !== undefined, (query) =>
        query.where((eb) =>
          eb.or([eb('institution_id', 'is', null), eb('institution_id', '=', institutionId!)]),
        ),
      )
      .orderBy('display_order')
      .orderBy('start_date')
      .orderBy('id')
      .execute();
  }

  async find(tx: Tx, id: string, lock = false): Promise<AdBannerRow | undefined> {
    const query = tx.selectFrom('ad_banners').selectAll().where('id', '=', id);
    return (lock ? query.forUpdate() : query).executeTakeFirst();
  }

  insert(tx: Tx, values: NewAdBanner): Promise<AdBannerRow> {
    return tx.insertInto('ad_banners').values(values).returningAll().executeTakeFirstOrThrow();
  }

  update(tx: Tx, id: string, changes: AdBannerChanges): Promise<AdBannerRow> {
    return tx
      .updateTable('ad_banners')
      .set(changes)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }
}
