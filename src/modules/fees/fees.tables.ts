import type { ColumnType, Generated } from 'kysely';

/**
 * Kysely types of the Fees tables (DDD 9.9). A business module adds its tables to `Database` here, so the platform
 * layer never imports a module (SDD 9.3 rule 2). Money is `numeric(12,2)`: read back as an exact decimal string
 * (`"1500.00"`) and written as one.
 */
declare module '../../platform/database/schema.js' {
  interface Database {
    fee_structures: FeeStructuresTable;
    fee_structure_categories: FeeStructureCategoriesTable;
    fee_structure_instalments: FeeStructureInstalmentsTable;
    student_fee_accounts: StudentFeeAccountsTable;
    student_fee_account_lines: StudentFeeAccountLinesTable;
    student_fee_instalments: StudentFeeInstalmentsTable;
    fee_receipts: FeeReceiptsTable;
    fee_receipt_settings: FeeReceiptSettingsTable;
  }
}

type Money = ColumnType<string, string, string>;
/** Money with a default of zero: left out of an insert. */
type MoneyOrZero = ColumnType<string, string | undefined, string>;
type Stamped = {
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  updated_at: ColumnType<Date, never, Date>;
  updated_by: string | null;
};

/** The fees of one class (`section_id` empty) or one section for one academic year. Deactivated, never deleted. */
export interface FeeStructuresTable extends Stamped {
  id: Generated<string>;
  version: Generated<number>;
  /** 1 active, 0 deactivated. */
  status: Generated<number>;
  society_id: string;
  institution_id: string;
  academic_year_id: string;
  class_id: string;
  section_id: string | null;
  /** The categories' amounts less their discounts, kept in step with them. */
  total_amount: Money;
  instalment_count: number;
}

/** One thing a structure bills (Tuition, Books). Deactivated, never deleted: a student's line may point at it. */
export interface FeeStructureCategoriesTable extends Stamped {
  id: Generated<string>;
  version: Generated<number>;
  status: Generated<number>;
  society_id: string;
  institution_id: string;
  fee_structure_id: string;
  /** Unique among the structure's active categories, any letter case. */
  category_name: string;
  amount: Money;
  /** The discount everyone on the structure gets, from zero to `amount`. */
  discount_amount: MoneyOrZero;
  display_order: Generated<number>;
}

/** One due date of a structure's plan, replaced as a set when the plan is edited. */
export interface FeeStructureInstalmentsTable extends Stamped {
  fee_structure_id: string;
  instalment_no: number;
  society_id: string;
  institution_id: string;
  due_date: string;
}

/** One student's fees for one year, the row a payment locks. `balance_amount` and `payment_status` are generated. */
export interface StudentFeeAccountsTable extends Stamped {
  id: Generated<string>;
  version: Generated<number>;
  society_id: string;
  institution_id: string;
  academic_year_id: string;
  student_enrolment_id: string;
  fee_structure_id: string;
  base_amount: Money;
  category_discount_amount: MoneyOrZero;
  additional_concession_amount: MoneyOrZero;
  concession_note: string | null;
  total_payable_amount: Money;
  paid_amount: MoneyOrZero;
  balance_amount: ColumnType<string, never, never>;
  /** 1 Not paid, 2 Partially paid, 3 Fully paid. */
  payment_status: ColumnType<number, never, never>;
  /** 1 Active, 0 Closed. */
  account_status: Generated<number>;
}

/** One category on a student's account; `net_amount` is generated. */
export interface StudentFeeAccountLinesTable extends Stamped {
  fee_account_id: string;
  fee_structure_category_id: string;
  society_id: string;
  institution_id: string;
  base_amount: Money;
  structure_discount_amount: MoneyOrZero;
  student_discount_amount: MoneyOrZero;
  net_amount: ColumnType<string, never, never>;
}

/** One instalment of a student's account. Its status is worked out when read, from the due date and the amounts. */
export interface StudentFeeInstalmentsTable extends Stamped {
  fee_account_id: string;
  instalment_no: number;
  society_id: string;
  institution_id: string;
  due_date: string;
  amount_due: Money;
  amount_paid: MoneyOrZero;
  is_amount_overridden: Generated<boolean>;
}

/** One payment and its numbered receipt. Never edited, never deleted; a cancelled one keeps its row. */
export interface FeeReceiptsTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  updated_at: ColumnType<Date, never, Date>;
  updated_by: string | null;
  society_id: string;
  institution_id: string;
  academic_year_id: string;
  fee_account_id: string;
  receipt_no: string;
  receipt_seq: ColumnType<string, string | number, never>;
  amount: ColumnType<string, string, never>;
  paid_date: string;
  /** 1 Cash, 2 Bank transfer, 3 UPI, 4 Cheque. */
  payment_mode: number;
  reference_no: string | null;
  note: string | null;
  proof_file_id: string | null;
  receipt_pdf_file_id: string | null;
  receipt_snapshot: ColumnType<unknown, string, never>;
  /** The logo the receipt prints, `null` when it prints none. */
  logo_file_id: ColumnType<string | null, string | null | undefined, never>;
  /** 1 Active, 0 Cancelled. */
  receipt_status: Generated<number>;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
}

/** What an Institution adds to the head of its receipts; no row until it saves a choice. */
export interface FeeReceiptSettingsTable extends Stamped {
  id: Generated<string>;
  version: Generated<number>;
  society_id: string;
  institution_id: string;
  show_logo: boolean;
  show_address: boolean;
  show_phone: boolean;
  /** Printed instead of the profile's address; `null` follows the profile. */
  address: string | null;
  /** Printed instead of the profile's phone number; `null` follows the profile. */
  phone: string | null;
}
