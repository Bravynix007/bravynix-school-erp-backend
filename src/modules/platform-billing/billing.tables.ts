import type { ColumnType, Generated } from 'kysely';

/**
 * Kysely types of the Platform billing tables (DDD 9.10). A business module
 * adds its tables to `Database` here, so the platform layer never imports a
 * module (SDD 9.3 rule 2).
 */
declare module '../../platform/database/schema.js' {
  interface Database {
    institution_price_rates: InstitutionPriceRatesTable;
    platform_dues: PlatformDuesTable;
    platform_due_proofs: PlatformDueProofsTable;
    receipt_contacts: ReceiptContactsTable;
  }
}

/**
 * One rate of an Institution, effective from a date. Its values are never
 * rewritten: a rate that has not started may be removed, and an edit adds a new
 * row. `rate_per_student_amount` is numeric(10,2), kept as an exact decimal
 * string.
 */
export interface InstitutionPriceRatesTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string;
  society_id: string;
  institution_id: string;
  rate_per_student_amount: string;
  /** A calendar date, `YYYY-MM-DD`. */
  effective_from_date: string;
  note: string | null;
  /** Set once, when the rate is deleted or replaced by an edit. */
  removed_at: ColumnType<Date | null, never, Date>;
  removed_by: ColumnType<string | null, never, string>;
}

/**
 * A due raised against an Institution for a period (DDD 9.10). The rate and every
 * amount are frozen when it is raised. Money columns are numeric, kept as exact
 * decimal strings; dates are `YYYY-MM-DD`. Never deleted.
 */
export interface PlatformDuesTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string;
  updated_at: ColumnType<Date, never, never>;
  updated_by: string | null;
  version: ColumnType<number, never, never>;
  society_id: string;
  institution_id: string;
  invoice_no: string;
  period_start_date: string;
  period_end_date: string;
  student_count_auto: number;
  student_count: number;
  student_count_note: string | null;
  price_rate_id: string;
  rate_per_student_amount: string;
  base_amount: string;
  adjustment_amount: string;
  adjustment_note: string | null;
  total_amount: string;
  due_date: string | null;
  /** 1 Due, 2 Paid, 0 Cancelled. */
  due_status: Generated<number>;
  paid_date: string | null;
  /** 1 Cash, 2 Bank transfer, 3 UPI, 4 Cheque. */
  payment_mode: number | null;
  payment_reference: string | null;
  /** When the due was marked paid: the receipt's "Issued on". Null for a due paid before migration 0093. */
  paid_marked_at: Date | null;
  /** When Super Admin took the receipt back; null while the Society may have it. */
  receipt_withdrawn_at: Date | null;
  /** The contact details the receipt was issued with (migration 0095); null for one that kept none. */
  receipt_email: string | null;
  receipt_phone: string | null;
  receipt_address: string | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
}

/**
 * The proof that a Paid due was paid (DDD 9.10): at most one for a due, replaced by removing and adding. Only whether
 * the school is shown it is ever changed.
 */
export interface PlatformDueProofsTable {
  id: Generated<string>;
  created_at: ColumnType<Date, never, never>;
  created_by: ColumnType<string, string, never>;
  society_id: ColumnType<string, string, never>;
  institution_id: ColumnType<string, string, never>;
  due_id: ColumnType<string, string, never>;
  file_id: ColumnType<string, string, never>;
  shown_to_school: Generated<boolean>;
}

/** The contact details Super Admin saved for receipts (DDD 9.10): one row, made by the migration. */
export interface ReceiptContactsTable {
  id: Generated<string>;
  created_at: ColumnType<Date, never, never>;
  created_by: ColumnType<string | null, never, never>;
  updated_at: ColumnType<Date, never, never>;
  updated_by: string | null;
  version: ColumnType<number, never, never>;
  /** Null until the first save, as are the two others. */
  email: string | null;
  phone: string | null;
  address: string | null;
}
