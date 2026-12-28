import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import { requireVersion } from '../../common/http/require-version.js';
import { pageMeta, pageOffset, parseSort } from '../../common/pagination/pagination.js';
import { fromCents, toCents } from '../../common/money/money.js';
import { Clock, toIstDate } from '../../common/time/clock.js';
import { fieldError } from '../../common/validation/field-error.js';
import { VersionedStatedReasonDto } from '../../common/validation/reason.dto.js';
import { AuditService, type AuditValues } from '../../platform/audit/index.js';
import {
  DatabaseService,
  platformTenant,
  updateStamp,
  type Tx,
} from '../../platform/database/index.js';
import {
  AccountStatus,
  BackgroundMailer,
  GrantDirectory,
  PersonDirectory,
  type SocietyOwner,
} from '../../platform/identity/index.js';
import type { FileLinks } from '../../platform/files/index.js';
import { IdempotencyService, wasReplayed } from '../../platform/idempotency/index.js';
import { Notifications } from '../../platform/notifications/index.js';
import { NumberSequenceService } from '../../platform/numbering/index.js';
import { InstitutionDirectory, type InstitutionRef } from '../../platform/tenancy/index.js';
import { dueRaisedEmail } from './due-email.js';
import { DueProofs, type ProofRecord } from './due-proofs.js';
import { DueReceipts } from './due-receipts.js';
import { NO_KEPT_CONTACTS, ReceiptContacts } from './receipt-contacts.js';
import { dueRaisedNotice } from './due.notice.js';
import {
  DUE_SORT_FIELDS,
  type DueQuoteQueryDto,
  type ListDuesQueryDto,
  type MarkDuePaidDto,
  type PaymentDto,
  type RaiseDueDto,
  type UpdateDueDto,
} from './due.dto.js';
import { DueRepository, type DueChanges, type DueRow } from './due.repository.js';
import {
  dueResource,
  dueSummary,
  peopleOfDues,
  type DueQuote,
  type DueResource,
  type DueSummary,
} from './due.resource.js';
import {
  DueStatus,
  dueAmounts,
  rateAtPeriodStart,
  requireDue,
  requireNotes,
  requirePaid,
  requirePaidBy,
  requirePeriod,
  receiptIssuedAt,
} from './due.rules.js';
import { PriceRateRepository } from './price-rate.repository.js';
import { rateInForce } from './price-rate.rules.js';

/** What a change to a Due writes, and what it does with the due once written. */
interface Decision {
  action: string;
  changes: DueChanges;
  /** Not `then`: an object with a `then` is awaited as a promise. */
  afterwards?: (tx: Tx, written: DueRow) => Promise<void>;
}

/** The name the idempotency store keeps with a raised due (API design 14.5). */
const RAISE_OPERATION = 'billing.raise_due';

function auditView(row: DueRow): AuditValues {
  return {
    invoice_no: row.invoice_no,
    period_start_date: row.period_start_date,
    period_end_date: row.period_end_date,
    student_count_auto: row.student_count_auto,
    student_count: row.student_count,
    student_count_note: row.student_count_note,
    price_rate_id: row.price_rate_id,
    rate_per_student_amount: row.rate_per_student_amount,
    base_amount: row.base_amount,
    adjustment_amount: row.adjustment_amount,
    adjustment_note: row.adjustment_note,
    total_amount: row.total_amount,
    due_date: row.due_date,
    due_status: row.due_status,
    paid_date: row.paid_date,
    payment_mode: row.payment_mode,
    payment_reference: row.payment_reference,
    receipt_withdrawn_at: row.receipt_withdrawn_at,
    receipt_email: row.receipt_email,
    receipt_phone: row.receipt_phone,
    receipt_address: row.receipt_address,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
  };
}

/**
 * PLT-24 to PLT-30 (PRD 9.3): what BravyNix charges an Institution for a period.
 * Super Admin only. A due freezes the rate, the count and every amount when it
 * is raised, takes its invoice number from the platform counter, and commits
 * with its audit entry. The Society's Owners are emailed once. While it is Due
 * it can be edited; it ends Paid or Cancelled. A Cancelled due is final. A
 * payment recorded wrong can be corrected or undone.
 */
@Injectable()
export class DueService {
  constructor(
    private readonly database: DatabaseService,
    private readonly dues: DueRepository,
    private readonly rates: PriceRateRepository,
    private readonly institutions: InstitutionDirectory,
    private readonly people: PersonDirectory,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly numbers: NumberSequenceService,
    private readonly grants: GrantDirectory,
    private readonly mailer: BackgroundMailer,
    private readonly notifications: Notifications,
    private readonly proofs: DueProofs,
    private readonly receipts: DueReceipts,
    private readonly contacts: ReceiptContacts,
    private readonly clock: Clock,
  ) {}

  /** PLT-24: the count and the rate a due for this period starts from; the rate is null while none applies. */
  async quote(
    principal: Principal,
    institutionId: string,
    query: DueQuoteQueryDto,
  ): Promise<DueQuote> {
    requirePeriod(query.periodStartDate, query.periodEndDate);
    const { history, students } = await this.database.transaction(
      platformTenant(principal),
      async (tx) => {
        await this.require(tx, institutionId);
        return {
          history: await this.rates.history(tx, institutionId),
          students: await this.institutions.activeStudents(tx, institutionId),
        };
      },
    );
    const rate = rateInForce(history, query.periodStartDate);
    return {
      institutionId,
      periodStartDate: query.periodStartDate,
      periodEndDate: query.periodEndDate,
      studentCountAuto: students,
      priceRateId: rate?.id ?? null,
      ratePerStudentAmount: rate?.rate_per_student_amount ?? null,
      rateEffectiveFromDate: rate?.effective_from_date ?? null,
      baseAmount: rate
        ? dueAmounts(students, rate.rate_per_student_amount, '0.00').baseAmount
        : null,
    };
  }

  /**
   * PLT-26. The rate in force on the first day of the period is copied onto the
   * due. Errors: 422 `NO_RATE_IN_FORCE`, `TOTAL_NEGATIVE` and `NOTE_REQUIRED`;
   * 409 `INVALID_STATE` for an Institution or Society that is no longer active.
   * The same key and body again gives the stored answer and sends no second email.
   */
  async raise(
    principal: Principal,
    key: string | string[] | undefined,
    body: RaiseDueDto,
  ): Promise<ApiResult<DueResource>> {
    requirePeriod(body.periodStartDate, body.periodEndDate);
    // The Society is only known once the Institution is read; the write then
    // opens a transaction that names both, as the audit policy needs.
    const known = await this.database.transaction(platformTenant(principal), (tx) =>
      this.require(tx, body.institutionId),
    );
    const author = await this.people.describe([principal.personId]);
    const tenant = platformTenant(principal, known.societyId, [body.institutionId]);

    // Asked before the transaction opens: the read takes a connection of its own, and parallel raises would otherwise
    // each hold one and wait for a second.
    const told: readonly SocietyOwner[] = (await this.grants.societyOwners(known.societyId)).filter(
      (owner) => owner.accountStatus === AccountStatus.Active,
    );
    const answer = await this.idempotency.run(
      { tenant, key, operation: RAISE_OPERATION, request: body },
      async (tx) => {
        const institution = await this.require(tx, body.institutionId);
        if (!institution.active) throw AppException.conflict(ErrorCode.INVALID_STATE);
        const rate = await this.rateFor(tx, body.institutionId, body.periodStartDate);
        const studentCountAuto = await this.institutions.activeStudents(tx, body.institutionId);
        const studentCountNote = body.studentCountNote ?? null;
        const adjustmentAmount = body.adjustmentAmount ?? '0.00';
        const adjustmentNote = body.adjustmentNote ?? null;
        requireNotes({
          studentCount: body.studentCount,
          studentCountAuto,
          studentCountNote,
          adjustmentAmount,
          adjustmentNote,
        });
        const amounts = dueAmounts(
          body.studentCount,
          rate.rate_per_student_amount,
          adjustmentAmount,
        );
        const row = await this.dues.insert(tx, {
          society_id: institution.societyId,
          institution_id: institution.id,
          invoice_no: await this.numbers.nextPlatformInvoice(tx, this.clock.todayIst()),
          period_start_date: body.periodStartDate,
          period_end_date: body.periodEndDate,
          student_count_auto: studentCountAuto,
          student_count: body.studentCount,
          student_count_note: studentCountNote,
          price_rate_id: rate.id,
          rate_per_student_amount: rate.rate_per_student_amount,
          base_amount: amounts.baseAmount,
          adjustment_amount: adjustmentAmount,
          adjustment_note: adjustmentNote,
          total_amount: amounts.totalAmount,
          due_date: body.dueDate ?? null,
          created_by: principal.personId,
          updated_by: principal.personId,
        });
        await this.audit.record(tx, {
          action: 'platform_due.raise',
          societyId: row.society_id,
          institutionId: row.institution_id,
          entityType: 'platform_due',
          entityId: row.id,
          after: auditView(row),
        });
        const names = await this.institutions.names(tx, [row.institution_id]);
        // The push is queued in this transaction, so a due is never raised without it (PRD 10).
        await this.notifications.notify(
          tx,
          dueRaisedNotice(
            {
              id: row.id,
              societyId: row.society_id,
              institutionId: row.institution_id,
              institutionName: names.get(row.institution_id)?.name ?? '',
              createdAt: row.created_at,
            },
            told.map((owner) => owner.id),
          ),
          principal.personId,
        );
        // A due is raised unpaid, so it has no proof yet.
        const raised = dueResource(row, names, author, null);
        return { result: ApiResult.created(raised), resourceId: row.id };
      },
    );
    if (!wasReplayed(answer)) this.emailOwners(told, answer.data);
    return answer;
  }

  /** PLT-25: dues across Societies, newest first unless sorted. */
  async list(principal: Principal, query: ListDuesQueryDto): Promise<ApiResult<DueSummary[]>> {
    const sort = parseSort(query.sort, DUE_SORT_FIELDS, [
      { field: 'createdAt', direction: 'desc' },
    ]);
    return this.database.transaction(platformTenant(principal), async (tx) => {
      const { rows, total } = await this.dues.page(
        tx,
        {
          q: query.q,
          societyId: query.societyId,
          institutionId: query.institutionId,
          statuses: query.dueStatus,
        },
        sort,
        query.limit,
        pageOffset(query.page, query.limit),
      );
      const names = await this.institutions.names(tx, [
        ...new Set(rows.map((row) => row.institution_id)),
      ]);
      return ApiResult.list(
        rows.map((row) => dueSummary(row, names)),
        pageMeta(query.page, query.limit, total),
      );
    });
  }

  /** PLT-27: 404 for an unknown due. */
  async get(principal: Principal, dueId: string): Promise<DueResource> {
    const detail = await this.database.transaction(platformTenant(principal), async (tx) =>
      this.detail(tx, await this.mustFind(tx, dueId)),
    );
    return this.present(detail);
  }

  /**
   * PLT-28: any of the fields of a raise except the Institution, for a due that is still Due. The count,
   * adjustment and notes are checked and the totals worked out again as when raising. A new `periodStartDate`
   * takes the rate in force on that day (422 `NO_RATE_IN_FORCE` if none); otherwise the frozen rate stays. A
   * request that changes nothing writes nothing: no new version, no audit entry.
   */
  async edit(principal: Principal, dueId: string, body: UpdateDueDto): Promise<DueResource> {
    const due = { version: body.version, only: requireDue };
    return this.change(principal, dueId, due, async (tx, current) => {
      const next = {
        periodStartDate: body.periodStartDate ?? current.period_start_date,
        periodEndDate: body.periodEndDate ?? current.period_end_date,
        studentCount: body.studentCount ?? current.student_count,
        studentCountNote:
          body.studentCountNote === undefined ? current.student_count_note : body.studentCountNote,
        // One spelling per amount, so -0.00 or 010.00 is no change from 0.00 or 10.00.
        adjustmentAmount:
          body.adjustmentAmount === undefined
            ? current.adjustment_amount
            : fromCents(toCents(body.adjustmentAmount)),
        adjustmentNote:
          body.adjustmentNote === undefined ? current.adjustment_note : body.adjustmentNote,
        dueDate: body.dueDate === undefined ? current.due_date : body.dueDate,
      };
      requirePeriod(next.periodStartDate, next.periodEndDate);
      const rate =
        next.periodStartDate === current.period_start_date
          ? { id: current.price_rate_id, rate_per_student_amount: current.rate_per_student_amount }
          : await this.rateFor(tx, current.institution_id, next.periodStartDate);
      requireNotes({
        studentCount: next.studentCount,
        studentCountAuto: current.student_count_auto,
        studentCountNote: next.studentCountNote,
        adjustmentAmount: next.adjustmentAmount,
        adjustmentNote: next.adjustmentNote,
      });
      const amounts = dueAmounts(
        next.studentCount,
        rate.rate_per_student_amount,
        next.adjustmentAmount,
      );
      const changes: DueChanges = {
        period_start_date: next.periodStartDate,
        period_end_date: next.periodEndDate,
        student_count: next.studentCount,
        student_count_note: next.studentCountNote,
        price_rate_id: rate.id,
        rate_per_student_amount: rate.rate_per_student_amount,
        base_amount: amounts.baseAmount,
        adjustment_amount: next.adjustmentAmount,
        adjustment_note: next.adjustmentNote,
        total_amount: amounts.totalAmount,
        due_date: next.dueDate,
      };
      const differs = Object.entries(changes).some(
        ([column, value]) => current[column as keyof DueRow] !== value,
      );
      return differs ? { action: 'platform_due.edit', changes } : undefined;
    });
  }

  /** The rate a due is worked out from, locked so it is not edited or deleted before the due is written. */
  private async rateFor(tx: Tx, institutionId: string, periodStartDate: string) {
    await this.rates.lock(tx, institutionId);
    return rateAtPeriodStart(await this.rates.history(tx, institutionId), periodStartDate);
  }

  /**
   * PLT-29: the money arrived. The paid date is today in India or earlier (400 on `paidDate`); the due must
   * still be Due (409 `INVALID_STATE`). A `proofFileId` is attached in the same transaction, under the rules of
   * PLT-65, so a refused file leaves the due unpaid. `showProofToSchool` with no proof is refused.
   */
  async markPaid(principal: Principal, dueId: string, body: MarkDuePaidDto): Promise<DueResource> {
    const { proofFileId, showProofToSchool } = body;
    if (showProofToSchool !== undefined && !proofFileId) {
      throw AppException.validation([
        fieldError('showProofToSchool', FieldErrorCode.INVALID_VALUE),
      ]);
    }
    return this.change(
      principal,
      dueId,
      { version: body.version, only: requireDue },
      async (inTx) => {
        requirePaidBy(body.paidDate, this.clock.todayIst());
        return {
          action: 'platform_due.mark_paid',
          changes: {
            due_status: DueStatus.Paid,
            paid_date: body.paidDate,
            payment_mode: body.paymentMode,
            payment_reference: body.paymentReference ?? null,
            paid_marked_at: this.clock.now(),
            ...(await this.contacts.toKeep(inTx)),
          },
          afterwards: proofFileId
            ? (tx: Tx, paid: DueRow) =>
                this.proofs.set(
                  tx,
                  principal,
                  paid,
                  { fileId: proofFileId, showToSchool: showProofToSchool },
                  'proofFileId',
                )
            : undefined,
        };
      },
    );
  }

  /**
   * PLT-70: what was recorded about the payment of a Paid due is corrected: all of it is sent, and a reference left
   * out is removed. The amounts cannot change (undo the payment for that). The same details write nothing.
   */
  async correctPayment(
    principal: Principal,
    dueId: string,
    body: PaymentDto,
  ): Promise<DueResource> {
    return this.change(
      principal,
      dueId,
      { version: body.version, only: requirePaid },
      (_tx, current) => {
        requirePaidBy(body.paidDate, toIstDate(receiptIssuedAt(current)));
        const reference = body.paymentReference ?? null;
        if (
          body.paidDate === current.paid_date &&
          body.paymentMode === current.payment_mode &&
          reference === current.payment_reference
        ) {
          return undefined;
        }
        return {
          action: 'platform_due.correct_payment',
          changes: {
            paid_date: body.paidDate,
            payment_mode: body.paymentMode,
            payment_reference: reference,
            paid_marked_at: receiptIssuedAt(current),
          },
        };
      },
    );
  }

  /**
   * PLT-71: the due was not paid after all, or was paid wrong: it is Due again and can be edited and marked paid
   * again. Its payment, its receipt and the proof of the payment go; the audit log keeps what they were.
   */
  async undoPayment(principal: Principal, dueId: string, version: number): Promise<DueResource> {
    return this.change(principal, dueId, { version, only: requirePaid }, () => ({
      action: 'platform_due.undo_payment',
      changes: {
        due_status: DueStatus.Due,
        paid_date: null,
        payment_mode: null,
        payment_reference: null,
        paid_marked_at: null,
        receipt_withdrawn_at: null,
        ...NO_KEPT_CONTACTS,
      },
      afterwards: (tx: Tx, due: DueRow) => this.proofs.clearAny(tx, due),
    }));
  }

  /** PLT-72: links to look at the receipt and to save it. */
  async receiptLinks(principal: Principal, dueId: string): Promise<FileLinks> {
    return this.onDue(principal, dueId, (tx, due) => this.receipts.links(tx, due));
  }

  /** PLT-68: takes the receipt back, so the Society is not given it; the due stays Paid. 404 when already taken back. */
  async withdrawReceipt(principal: Principal, dueId: string): Promise<DueResource> {
    return this.change(principal, dueId, { only: requirePaid }, (_tx, current) => {
      if (current.receipt_withdrawn_at !== null) throw AppException.notFound();
      return {
        action: 'platform_due.withdraw_receipt',
        changes: {
          receipt_withdrawn_at: this.clock.now(),
          paid_marked_at: receiptIssuedAt(current),
        },
      };
    });
  }

  /**
   * PLT-69: gives the receipt back after PLT-68, with the contact details in force now; a receipt that was not taken
   * back is left as it is.
   */
  async issueReceipt(principal: Principal, dueId: string): Promise<DueResource> {
    return this.change(principal, dueId, { only: requirePaid }, async (tx, current) =>
      current.receipt_withdrawn_at === null
        ? undefined
        : {
            action: 'platform_due.issue_receipt',
            changes: {
              receipt_withdrawn_at: null,
              paid_marked_at: receiptIssuedAt(current),
              ...(await this.contacts.toKeep(tx)),
            },
          },
    );
  }

  /** PLT-30: the due is withdrawn, with the reason kept. The row stays; only a due that is still Due can be cancelled. */
  async cancel(
    principal: Principal,
    dueId: string,
    body: VersionedStatedReasonDto,
  ): Promise<DueResource> {
    return this.change(principal, dueId, { version: body.version, only: requireDue }, () => ({
      action: 'platform_due.cancel',
      changes: {
        due_status: DueStatus.Cancelled,
        cancelled_at: this.clock.now(),
        cancelled_by: principal.personId,
        cancel_reason: body.reason,
      },
    }));
  }

  /**
   * The shape of every change to a due: it is found (404), locked, checked against the `version` the client read
   * when one is sent (409 `VERSION_CONFLICT`, before anything else) and against the state the change needs (409
   * `INVALID_STATE`). `decide` says what to write, or nothing, and what else to do with the written due; the write,
   * the audit entry, the new version and that commit together.
   */
  private async change(
    principal: Principal,
    dueId: string,
    needs: { version?: number; only: (status: number) => void },
    decide: (tx: Tx, current: DueRow) => Decision | undefined | Promise<Decision | undefined>,
  ): Promise<DueResource> {
    const detail = await this.onDue(principal, dueId, async (tx, current) => {
      if (needs.version !== undefined) requireVersion(current, needs.version);
      needs.only(current.due_status);
      const decision = await decide(tx, current);
      if (!decision) return this.detail(tx, current);
      await this.dues.update(tx, dueId, {
        ...decision.changes,
        ...updateStamp(principal.personId),
      });
      const updated = await this.mustFind(tx, dueId);
      await this.audit.record(tx, {
        action: decision.action,
        societyId: updated.society_id,
        institutionId: updated.institution_id,
        entityType: 'platform_due',
        entityId: dueId,
        before: auditView(current),
        after: auditView(updated),
      });
      await decision.afterwards?.(tx, updated);
      return this.detail(tx, updated);
    });
    return this.present(detail);
  }

  /** Runs `work` on the locked due, in a transaction that names its Society and Institution; 404 for an unknown one. */
  async onDue<Result>(
    principal: Principal,
    dueId: string,
    work: (tx: Tx, due: DueRow) => Promise<Result>,
  ): Promise<Result> {
    // The Society and Institution are only known once the due is read; the work then
    // runs in a transaction that names both, as the audit policy needs.
    const known = await this.database.transaction(platformTenant(principal), (tx) =>
      this.mustFind(tx, dueId),
    );
    const tenant = platformTenant(principal, known.society_id, [known.institution_id]);
    return this.database.transaction(tenant, async (tx) =>
      work(tx, await this.mustFind(tx, dueId, true)),
    );
  }

  /** What the full view of one due is made of, read in the transaction that found or wrote it. */
  private async detail(tx: Tx, row: DueRow) {
    const names = await this.institutions.names(tx, [row.institution_id]);
    return { row, names, proof: await this.proofs.view(tx, row.id) };
  }

  private async present(detail: {
    row: DueRow;
    names: Awaited<ReturnType<InstitutionDirectory['names']>>;
    proof: ProofRecord | null;
  }): Promise<DueResource> {
    const { row, names, proof } = detail;
    const people = await this.people.describe(peopleOfDues([row], proof));
    return dueResource(row, names, people, proof);
  }

  private async mustFind(tx: Tx, dueId: string, lock = false): Promise<DueRow> {
    const found = await this.dues.find(tx, dueId, lock);
    if (!found) throw AppException.notFound();
    return found;
  }

  /** 404 for an unknown Institution. */
  private async require(tx: Tx, institutionId: string): Promise<InstitutionRef> {
    const institution = await this.institutions.find(tx, institutionId);
    if (!institution) throw AppException.notFound();
    return institution;
  }

  /** Mails each Owner who can still sign in (PRD 10), after the commit; the push went with the due. */
  private emailOwners(owners: readonly SocietyOwner[], due: DueResource): void {
    for (const owner of owners) this.mailer.send(dueRaisedEmail(owner.email, due));
  }
}
