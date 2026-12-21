import { Injectable } from '@nestjs/common';
import { sql, type Insertable, type Selectable, type Updateable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type {
  FeeReceiptsTable,
  StudentFeeAccountLinesTable,
  StudentFeeAccountsTable,
  StudentFeeInstalmentsTable,
} from './fees.tables.js';

export type FeeAccountRow = Selectable<StudentFeeAccountsTable>;
export type NewFeeAccount = Insertable<StudentFeeAccountsTable>;
export type FeeAccountChanges = Updateable<StudentFeeAccountsTable>;
export type AccountLineRow = Selectable<StudentFeeAccountLinesTable>;
export type NewAccountLine = Insertable<StudentFeeAccountLinesTable>;
export type AccountInstalmentRow = Selectable<StudentFeeInstalmentsTable>;
export type NewAccountInstalment = Insertable<StudentFeeInstalmentsTable>;

/** One line of an account with its category's name. */
export interface BreakdownLine {
  category_id: string;
  category_name: string;
  base_amount: string;
  structure_discount_amount: string;
  student_discount_amount: string;
  net_amount: string;
}

/** A receipt as the Fees tab lists it. */
export type ReceiptRow = Pick<
  Selectable<FeeReceiptsTable>,
  | 'id'
  | 'receipt_no'
  | 'amount'
  | 'paid_date'
  | 'payment_mode'
  | 'reference_no'
  | 'receipt_status'
  | 'receipt_pdf_file_id'
  | 'note'
  | 'cancel_reason'
>;

/** The sum of a money column over the rows, as a two-decimal string (`0.00` for none). */
const sumOf = (column: string) =>
  sql<string>`coalesce(sum(${sql.ref(column)}), 0)::numeric(20,2)::text`;

/** Rows written in one statement, so a whole class does not meet the driver's limit on parameters. */
const CHUNK = 500;

function chunked<Row>(rows: readonly Row[]): Row[][] {
  return Array.from({ length: Math.ceil(rows.length / CHUNK) }, (_, index) =>
    rows.slice(index * CHUNK, (index + 1) * CHUNK),
  );
}

/** Queries on the student fee accounts, their lines and their instalments, in the caller's transaction. */
@Injectable()
export class FeeAccountRepository {
  /** The accounts of these enrolments, locked in ID order (the order every writer takes them, DDD 13.1). */
  async ofEnrolments(tx: Tx, enrolmentIds: readonly string[]): Promise<FeeAccountRow[]> {
    if (enrolmentIds.length === 0) return [];
    return tx
      .selectFrom('student_fee_accounts')
      .selectAll()
      .where('student_enrolment_id', 'in', enrolmentIds)
      .orderBy('id')
      .forUpdate()
      .execute();
  }

  /** One account, without a lock when `lock` is false (a read to find its structure), else held for the change. */
  find(tx: Tx, id: string, lock = false): Promise<FeeAccountRow | undefined> {
    const query = tx.selectFrom('student_fee_accounts').selectAll().where('id', '=', id);
    return (lock ? query.forUpdate() : query).executeTakeFirst();
  }

  /** The accounts that bill through a structure (the open ones only, when asked), locked in ID order. */
  ofStructure(tx: Tx, feeStructureId: string, openOnly = false): Promise<FeeAccountRow[]> {
    return tx
      .selectFrom('student_fee_accounts')
      .selectAll()
      .where('fee_structure_id', '=', feeStructureId)
      .$if(openOnly, (query) => query.where('account_status', '=', 1))
      .orderBy('id')
      .forUpdate()
      .execute();
  }

  async insertAccounts(tx: Tx, rows: readonly NewFeeAccount[]): Promise<void> {
    for (const part of chunked(rows)) {
      await tx.insertInto('student_fee_accounts').values(part).execute();
    }
  }

  update(tx: Tx, id: string, changes: FeeAccountChanges): Promise<FeeAccountRow> {
    return tx
      .updateTable('student_fee_accounts')
      .set(changes)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  /** The lines of these accounts, each with the name of its category (a student's discount follows the name). */
  lines(
    tx: Tx,
    accountIds: readonly string[],
  ): Promise<(AccountLineRow & { category_name: string })[]> {
    if (accountIds.length === 0) return Promise.resolve([]);
    return tx
      .selectFrom('student_fee_account_lines as l')
      .innerJoin('fee_structure_categories as c', 'c.id', 'l.fee_structure_category_id')
      .selectAll('l')
      .select('c.category_name')
      .where('l.fee_account_id', 'in', accountIds)
      .execute();
  }

  instalments(tx: Tx, accountIds: readonly string[]): Promise<AccountInstalmentRow[]> {
    if (accountIds.length === 0) return Promise.resolve([]);
    return tx
      .selectFrom('student_fee_instalments')
      .selectAll()
      .where('fee_account_id', 'in', accountIds)
      .orderBy('fee_account_id')
      .orderBy('instalment_no')
      .execute();
  }

  /** Sets what the student's own discount on one category of the account is. */
  async setLineDiscount(
    tx: Tx,
    accountId: string,
    categoryId: string,
    changes: Pick<
      Updateable<StudentFeeAccountLinesTable>,
      'student_discount_amount' | 'updated_by'
    >,
  ): Promise<void> {
    await tx
      .updateTable('student_fee_account_lines')
      .set(changes)
      .where('fee_account_id', '=', accountId)
      .where('fee_structure_category_id', '=', categoryId)
      .execute();
  }

  /** Takes off the accounts the lines of every category but these. */
  async deleteLinesExcept(
    tx: Tx,
    accountIds: readonly string[],
    keepCategoryIds: readonly string[],
  ): Promise<void> {
    if (accountIds.length === 0) return;
    await tx
      .deleteFrom('student_fee_account_lines')
      .where('fee_account_id', 'in', accountIds)
      .where('fee_structure_category_id', 'not in', keepCategoryIds)
      .execute();
  }

  async upsertLines(tx: Tx, rows: readonly NewAccountLine[]): Promise<void> {
    for (const part of chunked(rows)) {
      await tx
        .insertInto('student_fee_account_lines')
        .values(part)
        .onConflict((conflict) =>
          conflict.columns(['fee_account_id', 'fee_structure_category_id']).doUpdateSet((eb) => ({
            base_amount: eb.ref('excluded.base_amount'),
            structure_discount_amount: eb.ref('excluded.structure_discount_amount'),
            student_discount_amount: eb.ref('excluded.student_discount_amount'),
            updated_by: eb.ref('excluded.updated_by'),
          })),
        )
        .execute();
    }
  }

  /** Takes off the accounts the instalments beyond `count` (the plan got shorter). */
  async deleteInstalmentsBeyond(
    tx: Tx,
    accountIds: readonly string[],
    count: number,
  ): Promise<void> {
    if (accountIds.length === 0) return;
    await tx
      .deleteFrom('student_fee_instalments')
      .where('fee_account_id', 'in', accountIds)
      .where('instalment_no', '>', count)
      .execute();
  }

  async upsertInstalments(tx: Tx, rows: readonly NewAccountInstalment[]): Promise<void> {
    for (const part of chunked(rows)) {
      await tx
        .insertInto('student_fee_instalments')
        .values(part)
        .onConflict((conflict) =>
          conflict.columns(['fee_account_id', 'instalment_no']).doUpdateSet((eb) => ({
            due_date: eb.ref('excluded.due_date'),
            amount_due: eb.ref('excluded.amount_due'),
            amount_paid: eb.ref('excluded.amount_paid'),
            is_amount_overridden: eb.ref('excluded.is_amount_overridden'),
            updated_by: eb.ref('excluded.updated_by'),
          })),
        )
        .execute();
    }
  }

  /** The open account of an enrolment, without a lock (a read). */
  openOf(tx: Tx, studentEnrolmentId: string): Promise<FeeAccountRow | undefined> {
    return tx
      .selectFrom('student_fee_accounts')
      .selectAll()
      .where('student_enrolment_id', '=', studentEnrolmentId)
      .where('account_status', '=', 1)
      .executeTakeFirst();
  }

  /** The lines of an account in the order of the categories, with the name of each. */
  breakdown(tx: Tx, accountId: string): Promise<BreakdownLine[]> {
    return tx
      .selectFrom('student_fee_account_lines as l')
      .innerJoin('fee_structure_categories as c', 'c.id', 'l.fee_structure_category_id')
      .select([
        'l.fee_structure_category_id as category_id',
        'c.category_name',
        'l.base_amount',
        'l.structure_discount_amount',
        'l.student_discount_amount',
        'l.net_amount',
      ])
      .where('l.fee_account_id', '=', accountId)
      .orderBy('c.display_order')
      .orderBy('c.id')
      .execute();
  }

  /** Every receipt of an account, active or cancelled, newest first. */
  receipts(tx: Tx, accountId: string): Promise<ReceiptRow[]> {
    return tx
      .selectFrom('fee_receipts')
      .select([
        'id',
        'receipt_no',
        'amount',
        'paid_date',
        'payment_mode',
        'reference_no',
        'receipt_status',
        'receipt_pdf_file_id',
        'note',
        'cancel_reason',
      ])
      .where('fee_account_id', '=', accountId)
      .orderBy('paid_date', 'desc')
      .orderBy('receipt_seq', 'desc')
      .execute();
  }

  /** The open accounts of these enrolments, for a list. */
  openOfEnrolments(
    tx: Tx,
    enrolmentIds: readonly string[],
  ): Promise<
    Pick<
      FeeAccountRow,
      | 'id'
      | 'student_enrolment_id'
      | 'total_payable_amount'
      | 'paid_amount'
      | 'balance_amount'
      | 'payment_status'
    >[]
  > {
    if (enrolmentIds.length === 0) return Promise.resolve([]);
    return tx
      .selectFrom('student_fee_accounts')
      .select([
        'id',
        'student_enrolment_id',
        'total_payable_amount',
        'paid_amount',
        'balance_amount',
        'payment_status',
      ])
      .where('student_enrolment_id', 'in', enrolmentIds)
      .where('account_status', '=', 1)
      .execute();
  }

  /** The academic years in which these enrolments have an open account. */
  async yearsOfEnrolments(tx: Tx, enrolmentIds: readonly string[]): Promise<string[]> {
    if (enrolmentIds.length === 0) return [];
    const rows = await tx
      .selectFrom('student_fee_accounts')
      .select('academic_year_id')
      .distinct()
      .where('student_enrolment_id', 'in', enrolmentIds)
      .where('account_status', '=', 1)
      .execute();
    return rows.map((row) => row.academic_year_id);
  }

  /** What the open accounts of these enrolments come to, as two-decimal strings. */
  async totals(
    tx: Tx,
    enrolmentIds: readonly string[],
  ): Promise<{ total: string; paid: string; pending: string; owing: number }> {
    if (enrolmentIds.length === 0)
      return { total: '0.00', paid: '0.00', pending: '0.00', owing: 0 };
    const row = await tx
      .selectFrom('student_fee_accounts')
      .select([
        sumOf('total_payable_amount').as('total'),
        sumOf('paid_amount').as('paid'),
        sumOf('balance_amount').as('pending'),
        sql<number>`count(*) filter (where balance_amount > 0)::int`.as('owing'),
      ])
      .where('student_enrolment_id', 'in', enrolmentIds)
      .where('account_status', '=', 1)
      .executeTakeFirstOrThrow();
    return { ...row, owing: Number(row.owing) };
  }

  /** Those of these enrolments whose open account has the payment status (1 not paid, 2 partially, 3 fully paid). */
  async enrolmentsWithStatus(
    tx: Tx,
    enrolmentIds: readonly string[],
    paymentStatus: number,
  ): Promise<string[]> {
    if (enrolmentIds.length === 0) return [];
    const rows = await tx
      .selectFrom('student_fee_accounts')
      .select('student_enrolment_id')
      .where('student_enrolment_id', 'in', enrolmentIds)
      .where('account_status', '=', 1)
      .where('payment_status', '=', paymentStatus)
      .execute();
    return rows.map((row) => row.student_enrolment_id);
  }

  /** What every open account of the Institution in the year comes to, as two-decimal strings. */
  async yearTotals(
    tx: Tx,
    institutionId: string,
    academicYearId: string,
  ): Promise<{ total: string; paid: string; pending: string }> {
    return tx
      .selectFrom('student_fee_accounts')
      .select([
        sumOf('total_payable_amount').as('total'),
        sumOf('paid_amount').as('paid'),
        sumOf('balance_amount').as('pending'),
      ])
      .where('institution_id', '=', institutionId)
      .where('academic_year_id', '=', academicYearId)
      .where('account_status', '=', 1)
      .executeTakeFirstOrThrow();
  }

  /** How many of the structure's accounts hold an active receipt: the students whose payments an edit would touch. */
  async paidCount(tx: Tx, feeStructureId: string): Promise<number> {
    const row = await tx
      .selectFrom('student_fee_accounts as a')
      .select(sql<number>`count(*)::int`.as('count'))
      .where('a.fee_structure_id', '=', feeStructureId)
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('fee_receipts as r')
            .select(sql<number>`1`.as('one'))
            .whereRef('r.fee_account_id', '=', 'a.id')
            .where('r.receipt_status', '=', 1),
        ),
      )
      .executeTakeFirstOrThrow();
    return row.count;
  }
}
