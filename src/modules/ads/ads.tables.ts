import type { ColumnType, Generated } from 'kysely';

/** A business module adds its tables to `Database` here, so the platform layer never imports a module (SDD 9.3 rule 2). */
declare module '../../platform/database/schema.js' {
  interface Database {
    ad_banners: AdBannersTable;
  }
}

/** Kysely type of `ad_banners` (DDD 9.8): a banner of the home carousel. Deactivated (`status` 0), never deleted. */
export interface AdBannersTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  updated_at: ColumnType<Date, never, Date>;
  updated_by: string | null;
  version: Generated<number>;
  /** 1 active, 0 deactivated. */
  status: Generated<number>;
  society_id: string;
  /** 1 Society (shown in every Institution), 2 Institution. */
  scope: number;
  /** Set exactly when `scope` is 2. */
  institution_id: string | null;
  title: string;
  /** A Ready public file of purpose 11. */
  image_file_id: string;
  /** The address an admin pasted, kept only for reference: the picture was copied into the store. */
  source_image_url: string | null;
  link_url: string | null;
  /** `YYYY-MM-DD`. */
  start_date: string;
  end_date: string;
  /** 1 Everyone, 2 Parents, 3 Staff. */
  audience: Generated<number>;
  display_order: Generated<number>;
}
