import { Injectable } from '@nestjs/common';
import { sql, type Insertable, type Selectable, type Updateable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type {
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
