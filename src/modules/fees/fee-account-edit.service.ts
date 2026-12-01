import { HttpStatus, Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException, type FieldError } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import { requireVersion } from '../../common/http/require-version.js';
import { fromCents, toCents } from '../../common/money/money.js';
import { Clock } from '../../common/time/clock.js';
import { fieldError } from '../../common/validation/field-error.js';
import { AuditService, type AuditValues } from '../../platform/audit/index.js';
import { DatabaseService, updateStamp, type Tx } from '../../platform/database/index.js';
import { ScopeService, type InstitutionContext } from '../../platform/tenancy/index.js';
import { AcademicYearDirectory } from '../academic-setup/index.js';
import type {
  SetCategoryDiscountDto,
  SetConcessionDto,
  SetInstalmentsDto,
} from './fee-account-edit.dto.js';
import {
  discountRoom,
  figuresOf,
  planEdited,
  planInstalments,
  type LineFigures,
  type PlannedInstalment,
} from './fee-account.rules.js';
import {
  FeeAccountRepository,
  type AccountInstalmentRow,
  type BreakdownLine,
  type FeeAccountRow,
} from './fee-account.repository.js';
import { feeAccountResource, type FeeAccountResource } from './fee-read.resource.js';
import { FeeStructureRepository } from './fee-structure.repository.js';

/** What an edit works on: the account held for the change, its lines, its instalments and its structure's plan. */
interface HeldAccount {
  account: FeeAccountRow;
  lines: BreakdownLine[];
  instalments: AccountInstalmentRow[];
}

/** What an edit works out for the account: the new concession and note, the lines and the instalments. */
interface Restated {
  concession: bigint;
  note: string | null;
  lines: readonly LineFigures[];
  /** Left out, the instalments are planned again from the new total, keeping what the admin set while it fits. */
  instalments?: ReadonlyMap<number, bigint>;
}

/**
 * FEE-08 to FEE-11 (API design "As built (Phase 7 B4)", PRD 8.4, 8.5): what an admin changes on one student's account,
 * the extra concession, a discount on one category and the amounts of the instalments. Each locks the class, the
 * structure and then the account (DDD 13.1), checks the version, works the whole account out again (lines, totals,
 * instalments) and answers the account as FEE-07 shows it. A request that changes nothing writes nothing.
 */
@Injectable()
export class FeeAccountEditService {
  constructor(
    private readonly database: DatabaseService,
    private readonly accounts: FeeAccountRepository,
    private readonly structures: FeeStructureRepository,
    private readonly scope: ScopeService,
    private readonly years: AcademicYearDirectory,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /**
   * FEE-08: sets the extra concession (and its note), at most what the lines leave to pay (422
   * `DISCOUNT_EXCEEDS_TOTAL`, `max`), and never below what the student has paid (422 `WOULD_OVERPAY`).
   */
  async setConcession(
    principal: Principal,
    accountId: string,
    body: SetConcessionDto,
  ): Promise<FeeAccountResource> {
    const wanted = toCents(body.additionalConcessionAmount);
    const note = wanted === 0n ? null : (body.concessionNote?.trim() ?? null);
    return this.edit(principal, accountId, body.version, 'fee_account.concession_set', (held) => {
      const lines = linesOf(held.lines);
      const max = figuresOf(lines, 0n).total;
      if (wanted > max) throw exceeds('additionalConcessionAmount', max);
      return { concession: wanted, note, lines };
    });
  }

  /** FEE-09: takes the extra concession off, with its note. */
  revertConcession(
    principal: Principal,
    accountId: string,
    version: number,
  ): Promise<FeeAccountResource> {
    return this.edit(principal, accountId, version, 'fee_account.concession_reverted', (held) => ({
      concession: 0n,
      note: null,
      lines: linesOf(held.lines),
    }));
  }

  /**
   * FEE-10: sets what this student is given off one category over the structure's own discount (404 for a category
   * the account has no line for), at most what the category still costs and what the account has left to pay.
   */
  async setCategoryDiscount(
    principal: Principal,
    accountId: string,
    categoryId: string,
    body: SetCategoryDiscountDto,
  ): Promise<FeeAccountResource> {
    const wanted = toCents(body.discountAmount);
    return this.edit(
      principal,
      accountId,
      body.version,
      'fee_account.category_discount_set',
      (held) => {
        const lines = linesOf(held.lines);
        const concession = toCents(held.account.additional_concession_amount);
        const max = discountRoom(lines, categoryId, concession);
        if (max === undefined) throw AppException.notFound();
        if (wanted > max) throw exceeds('discountAmount', max);
        return {
          concession,
          note: held.account.concession_note,
          lines: lines.map((line) =>
            line.categoryId === categoryId ? { ...line, studentDiscount: wanted } : line,
          ),
        };
      },
    );
  }

  /**
   * FEE-11: sets the amount of every instalment of the account. They must be the account's own (400 `INVALID_VALUE`
   * on `instalments`) and add up to its total payable (422 `INSTALMENTS_DONT_ADD_UP`, `expected`). What the student
   * has paid fills the oldest first.
   */
  async setInstalments(
    principal: Principal,
    accountId: string,
    body: SetInstalmentsDto,
  ): Promise<FeeAccountResource> {
    return this.edit(principal, accountId, body.version, 'fee_account.instalments_set', (held) => {
      const known = new Set(held.instalments.map((entry) => entry.instalment_no));
      const amounts = new Map<number, bigint>();
      const errors: FieldError[] = [];
      body.instalments.forEach((entry, index) => {
        if (known.has(entry.instalmentNo) && !amounts.has(entry.instalmentNo)) {
          amounts.set(entry.instalmentNo, toCents(entry.amountDue));
        } else {
          errors.push(
            fieldError(`instalments[${index}].instalmentNo`, FieldErrorCode.INVALID_VALUE),
          );
        }
      });
      if (errors.length === 0 && amounts.size !== known.size) {
        errors.push(fieldError('instalments', FieldErrorCode.INVALID_VALUE));
      }
      if (errors.length > 0) throw AppException.validation(errors);
      const total = toCents(held.account.total_payable_amount);
      const sum = [...amounts.values()].reduce((all, amount) => all + amount, 0n);
      if (sum !== total) {
        throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.INSTALMENTS_DONT_ADD_UP, {
          errors: [
            {
              ...fieldError('instalments', ErrorCode.INSTALMENTS_DONT_ADD_UP),
              params: { expected: fromCents(total) },
            },
          ],
        });
      }
      return {
        concession: toCents(held.account.additional_concession_amount),
        note: held.account.concession_note,
        lines: linesOf(held.lines),
        instalments: amounts,
      };
    });
  }

  /**
   * Holds the account for a change and applies what `restate` works out: the lines' own discounts, the totals and
   * the instalments are written, one audit entry records the account before and after. 404 for an account that is
   * closed or not the caller's, 409 `VERSION_CONFLICT`, 422 `REFERENCE_INACTIVE` for a closed year, 422
   * `WOULD_OVERPAY` when the new total is less than what was paid.
   */
  private async edit(
    principal: Principal,
    accountId: string,
    version: number,
    action: string,
    restate: (held: HeldAccount) => Restated,
  ): Promise<FeeAccountResource> {
    const context = await this.contextOf(principal, accountId);
    const today = this.clock.todayIst();
    return this.database.transaction(context.tenant, async (tx) => {
      const held = await this.held(tx, accountId, version);
      const done = (await this.apply(tx, principal, held, restate(held), action)) ?? held;
      return feeAccountResource(
        done.account,
        done.lines,
        done.instalments,
        await this.accounts.receipts(tx, accountId),
        today,
        false,
      );
    });
  }

  /** The Institution of an account named by its ID alone, which the caller must reach (404 otherwise). */
  private async contextOf(principal: Principal, accountId: string): Promise<InstitutionContext> {
    const { tenant } = await this.scope.forPrincipal(principal);
    const found = await this.database.transaction(tenant, (tx) =>
      this.accounts.find(tx, accountId),
    );
    if (!found) throw AppException.notFound();
    return this.scope.requireInstitution(principal, found.institution_id);
  }

  /**
   * The account held in the lock order of DDD 13.1: found without a lock to know its structure, then the class, the
   * structure and the account. An account that moved to another structure meanwhile is a stale one.
   */
  private async held(tx: Tx, accountId: string, version: number): Promise<HeldAccount> {
    const seen = await this.accounts.find(tx, accountId);
    const structure = seen && (await this.structures.find(tx, seen.fee_structure_id));
    if (!seen || !structure) throw AppException.notFound();
    if (!(await this.structures.hold(tx, structure))) throw AppException.notFound();
    const account = await this.accounts.find(tx, accountId, true);
    if (account?.account_status !== 1) throw AppException.notFound();
    if (account.fee_structure_id !== structure.id) {
      throw AppException.versionConflict(account.version);
    }
    requireVersion(account, version);
    await this.years.requireActive(
      tx,
      structure.academic_year_id,
      structure.institution_id,
      'academicYearId',
    );
    return {
      account,
      lines: await this.accounts.breakdown(tx, accountId),
      instalments: await this.accounts.instalments(tx, [accountId]),
    };
  }

  /** Writes what the edit works out, or nothing when it changes nothing. Answers the account after, or `undefined`. */
  private async apply(
    tx: Tx,
    principal: Principal,
    held: HeldAccount,
    wanted: Restated,
    action: string,
  ): Promise<HeldAccount | undefined> {
    const { account } = held;
    const totals = figuresOf(wanted.lines, wanted.concession);
    const paid = toCents(account.paid_amount);
    if (paid > totals.total) {
      throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.WOULD_OVERPAY, {
        details: { studentEnrolmentIds: [account.student_enrolment_id] },
      });
    }
    const plan = held.instalments.map((entry) => ({
      instalmentNo: entry.instalment_no,
      dueDate: entry.due_date,
    }));
    const planned: PlannedInstalment[] = wanted.instalments
      ? planEdited(totals.total, paid, plan, wanted.instalments)
      : planInstalments(
          totals.total,
          paid,
          plan,
          held.instalments.map((entry) => ({
            instalmentNo: entry.instalment_no,
            amountDue: toCents(entry.amount_due),
            overridden: entry.is_amount_overridden,
          })),
        );
    const stamp = updateStamp(principal.personId);
    const changedLines = wanted.lines.filter((line) => {
      const before = held.lines.find((entry) => entry.category_id === line.categoryId)!;
      return toCents(before.student_discount_amount) !== line.studentDiscount;
    });
    const changedInstalments = planned.filter((entry) => {
      const before = held.instalments.find((row) => row.instalment_no === entry.instalmentNo)!;
      return (
        toCents(before.amount_due) !== entry.amountDue ||
        toCents(before.amount_paid) !== entry.amountPaid ||
        before.is_amount_overridden !== entry.overridden
      );
    });
    const accountChanges = {
      additional_concession_amount: fromCents(totals.concession),
      concession_note: wanted.note,
      category_discount_amount: fromCents(totals.categoryDiscount),
      total_payable_amount: fromCents(totals.total),
    };
    const accountSame =
      accountChanges.additional_concession_amount === account.additional_concession_amount &&
      accountChanges.concession_note === account.concession_note &&
      accountChanges.category_discount_amount === account.category_discount_amount &&
      accountChanges.total_payable_amount === account.total_payable_amount;
    if (accountSame && changedLines.length === 0 && changedInstalments.length === 0)
      return undefined;

    for (const line of changedLines) {
      await this.accounts.setLineDiscount(tx, account.id, line.categoryId, {
        student_discount_amount: fromCents(line.studentDiscount),
        ...stamp,
      });
    }
    const updated = await this.accounts.update(tx, account.id, { ...accountChanges, ...stamp });
    await this.accounts.upsertInstalments(
      tx,
      changedInstalments.map((entry) => {
        const before = held.instalments.find((row) => row.instalment_no === entry.instalmentNo)!;
        return {
          ...before,
          amount_due: fromCents(entry.amountDue),
          amount_paid: fromCents(entry.amountPaid),
          is_amount_overridden: entry.overridden,
          ...stamp,
        };
      }),
    );
    await this.audit.record(tx, {
      action,
      institutionId: account.institution_id,
      societyId: account.society_id,
      entityType: 'fee_account',
      entityId: account.id,
      before: auditView(account, held.lines, held.instalments),
      after: auditView(
        updated,
        await this.accounts.breakdown(tx, account.id),
        await this.accounts.instalments(tx, [account.id]),
      ),
    });
    return {
      account: updated,
      lines: await this.accounts.breakdown(tx, account.id),
      instalments: await this.accounts.instalments(tx, [account.id]),
    };
  }
}

function linesOf(lines: readonly BreakdownLine[]): LineFigures[] {
  return lines.map((line) => ({
    categoryId: line.category_id,
    base: toCents(line.base_amount),
    structureDiscount: toCents(line.structure_discount_amount),
    studentDiscount: toCents(line.student_discount_amount),
  }));
}

/** 422 `DISCOUNT_EXCEEDS_TOTAL` on a field, with the most it can be. */
function exceeds(field: string, max: bigint): AppException {
  return new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.DISCOUNT_EXCEEDS_TOTAL, {
    errors: [
      { field, code: 'MAX', message: `At most ${fromCents(max)}`, params: { max: fromCents(max) } },
    ],
  });
}

/**
 * What the audit log keeps of an account after a change by an admin: the concession and its note, the total, each
 * category's own discount for the student and each instalment's amount.
 */
function auditView(
  account: FeeAccountRow,
  lines: readonly BreakdownLine[],
  instalments: readonly AccountInstalmentRow[],
): AuditValues {
  return {
    additional_concession_amount: account.additional_concession_amount,
    concession_note: account.concession_note,
    category_discount_amount: account.category_discount_amount,
    total_payable_amount: account.total_payable_amount,
    student_discounts: Object.fromEntries(
      lines.map((line) => [line.category_name, line.student_discount_amount]),
    ),
    instalment_amounts: Object.fromEntries(
      instalments.map((entry) => [entry.instalment_no, entry.amount_due]),
    ),
  };
}
