import type { ColumnType, Generated } from 'kysely';
import type { AppPlatform } from '../../common/http/minimum-app-versions.js';

/** Kysely type of `app_versions` (DDD 9.2): two rows, made by the migration. */
export interface AppVersionsTable {
  id: Generated<string>;
  created_at: ColumnType<Date, never, never>;
  created_by: ColumnType<string | null, never, never>;
  updated_at: ColumnType<Date, never, never>;
  updated_by: string | null;
  version: ColumnType<number, never, never>;
  platform: ColumnType<AppPlatform, never, never>;
  minimum_version: string | null;
  update_url: string | null;
}
