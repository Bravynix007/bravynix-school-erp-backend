import type { ColumnType, Generated } from 'kysely';

/** Kysely types of the Tenancy tables (DDD 9.3). */

interface Stamps {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  updated_at: ColumnType<Date, never, Date>;
  updated_by: string | null;
  version: Generated<number>;
  /** 1 active, 0 inactive (soft delete, PRD 7.1). */
  status: Generated<number>;
}

export interface SocietiesTable extends Stamps {
  name: string;
  code: string;
  description: string | null;
  email: string | null;
  country_code: string | null;
  phone_number: string | null;
  website: string | null;
  founded_date: string | null;
  address_line_1: string | null;
  address_line_2: string | null;
  pincode: string | null;
  /** A Ready public file of purpose 1 (Society logo), set by PLT-48. */
  logo_file_id: string | null;
  /** A `DeletionStatus`: 0 none, 1 scheduled, 2 deleting, 3 deleted (PRD 9.10, DDD 14.4). */
  deletion_status: Generated<number>;
  /** When the purge may run; set while a deletion is scheduled and kept after it. */
  deletion_due_at: ColumnType<Date | null, never, Date | null>;
  deletion_scheduled_at: ColumnType<Date | null, never, Date | null>;
  deletion_scheduled_by: ColumnType<string | null, never, string | null>;
  /** When the Owners were told that a week is left. */
  deletion_reminded_at: ColumnType<Date | null, never, Date | null>;
  purge_started_at: ColumnType<Date | null, never, Date>;
  /** The steps of the purge that are done, in the order of `PURGE_STEPS`. */
  purge_steps_done: ColumnType<number, never, number>;
  /** What the purge has removed so far, by table (and `files`, `accounts`): counts only. */
  purge_counts: ColumnType<Record<string, number>, never, string>;
  /** The Owners to tell once the purge is done, held only while it runs: their accounts end before that. */
  deletion_notice_emails: ColumnType<string[] | null, never, string[] | null>;
  deleted_at: ColumnType<Date | null, never, Date>;
}

export interface InstitutionsTable extends Stamps {
  society_id: string;
  name: string;
  code: string;
  place: string | null;
  board_code: number | null;
  affiliation_number: string | null;
  gstin: string | null;
  email: string | null;
  country_code: string | null;
  phone_number: string | null;
  telephone: string | null;
  address_line_1: string;
  address_line_2: string | null;
  pincode: string | null;
  /** The place, from the platform masters: a city needs its state and a state its country. */
  country_id: string | null;
  state_id: string | null;
  city_id: string | null;
  /** numeric(9,6), kept as an exact decimal string. */
  latitude: string | null;
  longitude: string | null;
  /** A Ready public file of purpose 2 (Institution logo), set by INS-11. */
  logo_file_id: string | null;
  /** Set when its Society's deletion finishes: the row is then a tombstone. */
  deleted_at: ColumnType<Date | null, never, Date>;
}

/**
 * One block of a section of people (DDD 9.3): `section` 1 owners, 2 staff, 3
 * students. `created_at` and `created_by` are when and by whom it was set.
 * Active while `lifted_at` is empty; lifting keeps the row.
 */
export interface AccessBlocksTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string;
  updated_at: ColumnType<Date, never, Date>;
  updated_by: string | null;
  society_id: string;
  institution_id: string | null;
  section: number;
  reason: string;
  lifted_at: ColumnType<Date | null, never, Date>;
  lifted_by: ColumnType<string | null, never, string>;
}

/**
 * One class category an Institution offers (DDD 9.3). Insert-only: a row is deleted when the category is
 * unticked, and an update is not a right of the app role.
 */
export interface InstitutionClassCategoriesTable {
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  society_id: string;
  institution_id: string;
  class_category_id: string;
}
