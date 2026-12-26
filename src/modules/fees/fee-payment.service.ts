import { HttpStatus, Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode, ResultCode } from '../../common/http/error-codes.js';
import { fromCents, toCents } from '../../common/money/money.js';
import { Clock } from '../../common/time/clock.js';
import { fieldError } from '../../common/validation/field-error.js';
import { AuditService } from '../../platform/audit/index.js';
import { insertStamp, type Tx } from '../../platform/database/index.js';
import { FileDirectory, FilePurpose } from '../../platform/files/index.js';
import { IdempotencyService } from '../../platform/idempotency/index.js';
import { JobQueue } from '../../platform/jobs/index.js';
import { Notifications } from '../../platform/notifications/index.js';
import { NumberSequenceService, academicYearLabel } from '../../platform/numbering/index.js';
import { InstitutionDirectory } from '../../platform/tenancy/index.js';
import {
  AcademicYearDirectory,
  ClassDirectory,
  SectionDirectory,
} from '../academic-setup/index.js';
import { FeeAccountAccess } from './fee-account-access.js';
import { FeeAccountPaid } from './fee-account-paid.js';
import { FeeAccountRepository, type FeeAccountRow } from './fee-account.repository.js';
import { FeePeople } from './fee-people.js';
import { FeeReceiptHead } from './fee-receipt-head.js';
import type { RecordPaymentDto } from './fee-payment.dto.js';
import { needsReference, paidDateProblem } from './fee-payment.rules.js';
import { paymentRecordedNotice } from './fee-reminder.notice.js';
import { feeAccountResource } from './fee-read.resource.js';
import { FeeReceiptRepository, type FeeReceiptRow } from './fee-receipt.repository.js';
import { paymentOutcome, type PaymentOutcome } from './fee-receipt.resource.js';
import { fullName, type ReceiptSnapshot } from './fee-receipt.snapshot.js';
import { RENDER_RECEIPT_JOB, type RenderReceiptPayload } from './receipt-pdf.processor.js';

/** The name the idempotency store keeps with a payment (API design 14.5). */
const RECORD_OPERATION = 'fees.record_payment';

/**
 * FEE-12 (API design 10.20, PRD 8.4): one payment against a student's account, and the numbered receipt for it. One
 * transaction holds the account (DDD 13.1), takes the next gap-free number of the Institution's year, writes the
 * receipt with the snapshot of what it shows, adds to what the student has paid, fills the oldest instalments and
 * audits. Anything that fails rolls the number back with the rest, so numbers never have a gap. A retry with the same
 * `Idempotency-Key` gets the first answer and a receipt is made once.
 */
@Injectable()
export class FeePaymentService {
  constructor(
    private readonly access: FeeAccountAccess,
    private readonly accounts: FeeAccountRepository,
    private readonly receipts: FeeReceiptRepository,
    private readonly paid: FeeAccountPaid,
    private readonly people: FeePeople,
    private readonly institutions: InstitutionDirectory,
    private readonly years: AcademicYearDirectory,
    private readonly classes: ClassDirectory,
    private readonly sections: SectionDirectory,
    private readonly files: FileDirectory,
    private readonly head: FeeReceiptHead,
    private readonly numbers: NumberSequenceService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly jobs: JobQueue,
    private readonly notifications: Notifications,
    private readonly clock: Clock,
  ) {}

  /**
   * 201 with the receipt and the account after. 400 for an amount of nothing and for a mode that needs a reference
   * and has none; 404 for an account out of reach; 422 `ACCOUNT_CLOSED`, `DATE_IN_FUTURE`,
   * `DATE_OUTSIDE_CURRENT_YEAR` (before the year began), `AMOUNT_EXCEEDS_BALANCE` (`max`, the balance); 400
   * `INVALID_VALUE` on `proofFileId` for a file that is not a Ready payment proof of the Institution.
   */
  async record(
    principal: Principal,
    key: string | string[] | undefined,
    accountId: string,
    body: RecordPaymentDto,
  ): Promise<ApiResult<PaymentOutcome>> {
    const amount = toCents(body.amount);
    const problems = [
      ...(amount === 0n ? [fieldError('amount', FieldErrorCode.OUT_OF_RANGE)] : []),
      ...(needsReference(body.paymentMode) && body.referenceNo === undefined
        ? [fieldError('referenceNo', FieldErrorCode.REQUIRED)]
        : []),
    ];
    if (problems.length > 0) throw AppException.validation(problems);
    const context = await this.access.ofAccount(principal, accountId);
    return this.idempotency.run(
      {
        tenant: { ...context.tenant, personId: principal.personId },
        key,
        operation: RECORD_OPERATION,
        request: { accountId, ...body },
      },
      async (tx) => {
        const outcome = await this.write(tx, principal, accountId, body, amount);
        return {
          result: ApiResult.created(outcome.outcome, ResultCode.PAYMENT_RECORDED),
          resourceId: outcome.receiptId,
        };
      },
    );
  }

  private async write(
    tx: Tx,
    principal: Principal,
    accountId: string,
    body: RecordPaymentDto,
    amount: bigint,
  ): Promise<{ outcome: PaymentOutcome; receiptId: string }> {
    const account = await this.accounts.find(tx, accountId, true);
    if (!account) throw AppException.notFound();
    if (account.account_status !== 1) {
      throw AppException.businessRule(ErrorCode.ACCOUNT_CLOSED);
    }
    const year = await this.years.openYear(tx, account.academic_year_id, account.institution_id);
    if (!year) throw AppException.notFound();
    const today = this.clock.todayIst();
    const dateProblem = paidDateProblem(body.paidDate, today, year.startDate);
    if (dateProblem) throw AppException.businessRule(dateProblem);
    if (body.proofFileId !== undefined) {
      await this.files.requireReady(
        tx,
        body.proofFileId,
        { purpose: FilePurpose.PaymentProof, institutionId: account.institution_id },
        'proofFileId',
      );
    }
    const balance = toCents(account.total_payable_amount) - toCents(account.paid_amount);
    if (amount > balance) throw exceeds(balance);

    const institution = await this.institutions.find(tx, account.institution_id);
    if (!institution) throw AppException.notFound();
    // The label is worked out from the dates once, with the year's first receipt; AY-03 can change the dates later, and
    // the year goes on numbering under the label it began with.
    const yearLabel =
      (await this.receipts.labelOf(tx, account.institution_id, account.academic_year_id)) ??
      academicYearLabel(year.startDate, year.endDate);
    const { receiptNo, receiptSeq } = await this.numbers.nextFeeReceipt(tx, {
      societyId: account.society_id,
      institutionId: account.institution_id,
      institutionCode: institution.code,
      yearLabel,
    });
    const head = await this.head.of(tx, account.institution_id);
    const paidAfter = toCents(account.paid_amount) + amount;
    const snapshot: ReceiptSnapshot = {
      institution: { name: institution.name, code: institution.code, ...head.lines },
      student: await this.studentOf(tx, account),
      academicYear: yearLabel,
      receiptNo,
      amount: fromCents(amount),
      paidDate: body.paidDate,
      paymentMode: body.paymentMode,
      referenceNo: body.referenceNo ?? null,
      totalPayableAmount: account.total_payable_amount,
      paidAmount: fromCents(paidAfter),
      balanceAmount: fromCents(toCents(account.total_payable_amount) - paidAfter),
    };
    const receipt = await this.receipts.insert(tx, {
      society_id: account.society_id,
      institution_id: account.institution_id,
      academic_year_id: account.academic_year_id,
      fee_account_id: account.id,
      receipt_no: receiptNo,
      receipt_seq: receiptSeq,
      amount: fromCents(amount),
      paid_date: body.paidDate,
      payment_mode: body.paymentMode,
      reference_no: body.referenceNo ?? null,
      note: body.note ?? null,
      proof_file_id: body.proofFileId ?? null,
      receipt_snapshot: JSON.stringify(snapshot),
      logo_file_id: head.logoFileId,
      ...insertStamp(principal.personId),
    });
    const updated = await this.paid.set(tx, principal, account, paidAfter);
    await this.audit.record(tx, {
      action: 'fee_receipt.recorded',
      institutionId: account.institution_id,
      societyId: account.society_id,
      entityType: 'fee_receipt',
      entityId: receipt.id,
      before: { paid_amount: account.paid_amount },
      after: {
        receipt_no: receipt.receipt_no,
        amount: receipt.amount,
        paid_date: receipt.paid_date,
        payment_mode: receipt.payment_mode,
        reference_no: receipt.reference_no,
        paid_amount: updated.paid_amount,
      },
    });
    // The worker draws the PDF; the receipt reads "preparing" until it has (DDD 13.5).
    await this.jobs.enqueue(tx, {
      kind: RENDER_RECEIPT_JOB,
      societyId: receipt.society_id,
      institutionId: receipt.institution_id,
      startedBy: principal.personId,
      payload: { receiptId: receipt.id, cancelled: false } satisfies RenderReceiptPayload,
    });
    await this.tellGuardians(tx, principal, account, receipt);
    return {
      receiptId: receipt.id,
      outcome: paymentOutcome(receipt, await this.accountAfter(tx, updated, today)),
    };
  }

  /** "Payment recorded" goes to the people with a login who guard the student (PRD 8.6), and opens the receipt. */
  private async tellGuardians(
    tx: Tx,
    principal: Principal,
    account: FeeAccountRow,
    receipt: FeeReceiptRow,
  ): Promise<void> {
    const [student] = await this.people.guardiansOf(tx, [account.student_enrolment_id]);
    if (!student) return;
    await this.notifications.notify(
      tx,
      paymentRecordedNotice(
        {
          id: receipt.id,
          societyId: receipt.society_id,
          institutionId: receipt.institution_id,
          createdAt: receipt.created_at,
        },
        student.firstName,
        student.userIds.map((userId) => ({ userId, studentId: student.studentId })),
      ),
      principal.personId,
    );
  }

  private async accountAfter(tx: Tx, account: FeeAccountRow, today: string) {
    return feeAccountResource(
      account,
      await this.accounts.breakdown(tx, account.id),
      await this.accounts.instalments(tx, [account.id]),
      await this.accounts.receipts(tx, account.id),
      today,
      false,
    );
  }

  /** Who the receipt names: the student, and the class and section they sit in. */
  private async studentOf(tx: Tx, account: FeeAccountRow): Promise<ReceiptSnapshot['student']> {
    const student = await this.people.describe(tx, account.student_enrolment_id);
    if (!student) throw AppException.notFound();
    const section =
      student.sectionId === null
        ? undefined
        : (await this.sections.names(tx, [student.sectionId])).get(student.sectionId);
    return {
      name: fullName(student.firstName, student.lastName),
      admissionNo: student.admissionNo,
      className:
        (await this.classes.displayNameOf(tx, student.classId, account.institution_id)) ?? '',
      sectionName: section?.displayName ?? null,
    };
  }
}

/** 422 `AMOUNT_EXCEEDS_BALANCE` on `amount`, with the most it can be. */
function exceeds(balance: bigint): AppException {
  return new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.AMOUNT_EXCEEDS_BALANCE, {
    errors: [
      {
        field: 'amount',
        code: ErrorCode.AMOUNT_EXCEEDS_BALANCE,
        message: `At most ${fromCents(balance)}`,
        params: { max: fromCents(balance) },
      },
    ],
  });
}
