import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { fromCents, toCents } from '../../common/money/money.js';
import { newId } from '../../common/ids/ids.js';
import { AuditService, type AuditValues } from '../../platform/audit/index.js';
import { insertStamp, updateStamp, type Tx } from '../../platform/database/index.js';
import { figuresOf, linesFor, planInstalments, type HeldInstalment } from './fee-account.rules.js';
import {
  FeeAccountRepository,
  type AccountLineRow,
  type FeeAccountRow,
  type NewAccountInstalment,
  type NewAccountLine,
  type NewFeeAccount,
} from './fee-account.repository.js';
import type { CategoryRow, FeeStructureRow, PlanRow } from './fee-structure.repository.js';

/** A structure as accounts are built from it: the row, its active categories and its plan. */
export interface BillingStructure {
  row: FeeStructureRow;
  categories: readonly CategoryRow[];
  plan: readonly PlanRow[];
}

/**
 * Builds and rebuilds student fee accounts from a structure (PRD 8.5, DDD 13.1): the lines, the totals and the
 * instalments. One writer for every flow that bills a student (adding a structure, editing it, a student joining or
 * moving), so they all do the sum the same way. The caller holds the class lock and the structure first (the lock
 * order of DDD 13.1); this takes the accounts in ID order.
 */
@Injectable()
export class FeeAccountSync {
  constructor(
    private readonly accounts: FeeAccountRepository,
    private readonly audit: AuditService,
  ) {}

  /**
   * Bills these enrolments through the structure, each in one account. An enrolment with an account has it moved to
   * the structure and recomputed (a closed one is reopened); one without gets a new one. A student's own discount
   * on a category stays, found by the category, or by its name when the account comes from another structure; the
   * extra concession stays up to what the new total allows; the amounts an admin set on instalments stay while the
   * plan has the same number of them and the structure is the same. What a student has paid fills the oldest
   * instalment first. Each account that already existed and changes is audited, with what it held before and after,
   * in the same transaction (`fee_account.rebilled`). 422 `WOULD_OVERPAY` (with `studentEnrolmentIds`) when the new
   * total is less than a student has paid, and nothing is written. Answers how many accounts were written.
   */
  async bill(
    tx: Tx,
    structure: BillingStructure,
    enrolmentIds: readonly string[],
  ): Promise<number> {
    if (enrolmentIds.length === 0) return 0;
    const { row, categories, plan } = structure;
    const existing = await this.accounts.ofEnrolments(tx, enrolmentIds);
    const byEnrolment = new Map(existing.map((account) => [account.student_enrolment_id, account]));
    const accountIds = existing.map((account) => account.id);
    const oldLines = groupBy(
      await this.accounts.lines(tx, accountIds),
      (line) => line.fee_account_id,
    );
    const oldInstalments = groupBy(
      await this.accounts.instalments(tx, accountIds),
      (entry) => entry.fee_account_id,
    );
    const figures = categories.map((category) => ({
      id: category.id,
      amount: toCents(category.amount),
      discount: toCents(category.discount_amount),
    }));

    const overpaid: string[] = [];
    const created: NewFeeAccount[] = [];
    const lines: NewAccountLine[] = [];
    const instalments: NewAccountInstalment[] = [];
    const updates: {
      account: FeeAccountRow;
      changes: Parameters<FeeAccountRepository['update']>[2];
    }[] = [];

    for (const enrolmentId of enrolmentIds) {
      const account = byEnrolment.get(enrolmentId);
      const accountLines = linesFor(
        figures,
        account ? carriedDiscounts(categories, oldLines.get(account.id) ?? []) : undefined,
      );
      const totals = figuresOf(
        accountLines,
        account ? toCents(account.additional_concession_amount) : 0n,
      );
      const paid = account ? toCents(account.paid_amount) : 0n;
      if (paid > totals.total) {
        overpaid.push(enrolmentId);
        continue;
      }
      const held: HeldInstalment[] | undefined =
        account && account.fee_structure_id === row.id
          ? (oldInstalments.get(account.id) ?? []).map((entry) => ({
              instalmentNo: entry.instalment_no,
              amountDue: toCents(entry.amount_due),
              overridden: entry.is_amount_overridden,
            }))
          : undefined;
      const planned = planInstalments(totals.total, paid, plan.map(planOf), held);
      const accountId = account?.id ?? newId();
      if (account) {
        updates.push({
          account,
          changes: {
            fee_structure_id: row.id,
            base_amount: fromCents(totals.base),
            category_discount_amount: fromCents(totals.categoryDiscount),
            additional_concession_amount: fromCents(totals.concession),
            concession_note: totals.concession === 0n ? null : account.concession_note,
            total_payable_amount: fromCents(totals.total),
            account_status: 1,
            ...updateStamp(),
          },
        });
      } else {
        created.push({
          id: accountId,
          society_id: row.society_id,
          institution_id: row.institution_id,
          academic_year_id: row.academic_year_id,
          student_enrolment_id: enrolmentId,
          fee_structure_id: row.id,
          base_amount: fromCents(totals.base),
          category_discount_amount: fromCents(totals.categoryDiscount),
          additional_concession_amount: '0.00',
          total_payable_amount: fromCents(totals.total),
          ...insertStamp(),
        });
      }
      for (const line of accountLines) {
        lines.push({
          fee_account_id: accountId,
          fee_structure_category_id: line.categoryId,
          society_id: row.society_id,
          institution_id: row.institution_id,
          base_amount: fromCents(line.base),
          structure_discount_amount: fromCents(line.structureDiscount),
          student_discount_amount: fromCents(line.studentDiscount),
          ...insertStamp(),
        });
      }
      for (const entry of planned) {
        instalments.push({
          fee_account_id: accountId,
          instalment_no: entry.instalmentNo,
          society_id: row.society_id,
          institution_id: row.institution_id,
          due_date: entry.dueDate,
          amount_due: fromCents(entry.amountDue),
          amount_paid: fromCents(entry.amountPaid),
          is_amount_overridden: entry.overridden,
          ...insertStamp(),
        });
      }
    }

    if (overpaid.length > 0) {
      throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.WOULD_OVERPAY, {
        details: { studentEnrolmentIds: overpaid },
      });
    }
    await this.accounts.insertAccounts(tx, created);
    for (const { account, changes } of updates) {
      await this.accounts.update(tx, account.id, changes);
      await this.auditRebilled(tx, account, changes);
    }
    await this.accounts.deleteLinesExcept(
      tx,
      accountIds,
      categories.map((category) => category.id),
    );
    await this.accounts.upsertLines(tx, lines);
    await this.accounts.deleteInstalmentsBeyond(tx, accountIds, plan.length);
    await this.accounts.upsertInstalments(tx, instalments);
    return created.length + updates.length;
  }

  /**
   * Closes these accounts (their enrolment was cancelled, or no structure bills them now), each audited like any other
   * change to an account. A closed account keeps its lines, instalments and receipts. Answers how many were closed.
   */
  async close(tx: Tx, accounts: readonly FeeAccountRow[]): Promise<number> {
    const open = accounts.filter((account) => account.account_status === 1);
    for (const account of open) {
      const changes = { account_status: 0, ...updateStamp() };
      await this.accounts.update(tx, account.id, changes);
      await this.auditRebilled(tx, account, changes);
    }
    return open.length;
  }

  /** One audit entry for an account that was billed again, unless the figures it keeps are the same. */
  private async auditRebilled(
    tx: Tx,
    account: FeeAccountRow,
    changes: Parameters<FeeAccountRepository['update']>[2],
  ): Promise<void> {
    const before = rebilledView(account);
    const after = rebilledView({ ...account, ...changes });
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    await this.audit.record(tx, {
      action: 'fee_account.rebilled',
      institutionId: account.institution_id,
      societyId: account.society_id,
      entityType: 'fee_account',
      entityId: account.id,
      before,
      after,
    });
  }
}

/**
 * What the audit log keeps of an account that is billed again: its structure, its lines' total and discounts, its
 * total payable and its concession.
 */
function rebilledView(
  account: Pick<
    FeeAccountRow,
    | 'student_enrolment_id'
    | 'fee_structure_id'
    | 'base_amount'
    | 'category_discount_amount'
    | 'total_payable_amount'
    | 'additional_concession_amount'
    | 'account_status'
  >,
): AuditValues {
  return {
    student_enrolment_id: account.student_enrolment_id,
    fee_structure_id: account.fee_structure_id,
    base_amount: account.base_amount,
    category_discount_amount: account.category_discount_amount,
    total_payable_amount: account.total_payable_amount,
    additional_concession_amount: account.additional_concession_amount,
    account_status: account.account_status,
  };
}

function planOf(entry: PlanRow): { instalmentNo: number; dueDate: string } {
  return { instalmentNo: entry.instalment_no, dueDate: entry.due_date };
}

/** A student's own discount per category of the new structure: the same category's, or the one of the same name. */
function carriedDiscounts(
  categories: readonly CategoryRow[],
  old: readonly (AccountLineRow & { category_name: string })[],
): Map<string, bigint> {
  const carried = new Map<string, bigint>();
  for (const category of categories) {
    const name = category.category_name.trim().toLowerCase();
    const hit =
      old.find((line) => line.fee_structure_category_id === category.id) ??
      old.find((line) => line.category_name.trim().toLowerCase() === name);
    if (hit) carried.set(category.id, toCents(hit.student_discount_amount));
  }
  return carried;
}

function groupBy<Row>(rows: readonly Row[], key: (row: Row) => string): Map<string, Row[]> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}
