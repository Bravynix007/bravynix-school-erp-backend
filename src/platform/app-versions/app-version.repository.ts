import { Injectable } from '@nestjs/common';
import type { Selectable } from 'kysely';
import type { AppPlatform } from '../../common/http/minimum-app-versions.js';
import { updateStamp, type Db, type Tx } from '../database/index.js';
import type { AppVersionsTable } from './app-version.tables.js';

export type AppVersionRow = Selectable<AppVersionsTable>;

@Injectable()
export class AppVersionRepository {
  list(db: Db): Promise<AppVersionRow[]> {
    return db.selectFrom('app_versions').selectAll().orderBy('platform').execute();
  }

  lock(tx: Tx, platform: AppPlatform): Promise<AppVersionRow> {
    return tx
      .selectFrom('app_versions')
      .selectAll()
      .where('platform', '=', platform)
      .forUpdate()
      .executeTakeFirstOrThrow();
  }

  /** The row's new values; `version` and `updated_at` are moved by triggers. */
  save(
    tx: Tx,
    platform: AppPlatform,
    values: { minimum_version: string | null; update_url: string | null },
  ): Promise<AppVersionRow> {
    return tx
      .updateTable('app_versions')
      .set({ ...values, ...updateStamp() })
      .where('platform', '=', platform)
      .returningAll()
      .executeTakeFirstOrThrow();
  }
}
