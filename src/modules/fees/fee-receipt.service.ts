import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { toCents } from '../../common/money/money.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService } from '../../platform/audit/index.js';
import { DatabaseService, updateStamp } from '../../platform/database/index.js';
import { FeeAccountAccess } from './fee-account-access.js';
import { FeeAccountPaid } from './fee-account-paid.js';
import { FeeAccountRepository } from './fee-account.repository.js';
import type { CancelReceiptDto } from './fee-payment.dto.js';
import { feeAccountResource } from './fee-read.resource.js';
import { FeeReceiptRepository } from './fee-receipt.repository.js';
import {
  feeReceiptResource,
  paymentOutcome,
  type FeeReceiptResource,
  type PaymentOutcome,
} from './fee-receipt.resource.js';

/**
 * FEE-13 and FEE-14 (API design 10.21, PRD 8.4): one receipt, and cancelling it. A cancelled receipt stays, with who
 * cancelled it and why, and its number is never given again; the amount comes off what the student has paid, so the
 * balance goes back up and the instalments fill again, oldest first.
 */
@Injectable()
export class FeeReceiptService {
  constructor(
    private readonly database: DatabaseService,
    private readonly access: FeeAccountAccess,
    private readonly accounts: FeeAccountRepository,
    private readonly receipts: FeeReceiptRepository,
    private readonly paid: FeeAccountPaid,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** FEE-13: one receipt; 404 for one the caller does not reach. */
  async one(principal: Principal, receiptId: string): Promise<FeeReceiptResource> {
    const context = await this.access.ofReceipt(principal, receiptId);
    return this.database.transaction(context.tenant, async (tx) => {
      const receipt = await this.receipts.find(tx, receiptId);
      if (!receipt) throw AppException.notFound();
      return feeReceiptResource(receipt);
    });
  }

  /**
   * FEE-14: cancels an active receipt (409 `ALREADY_CANCELLED` for one that is not). The account is held first and the
   * receipt after, so two cancels of one receipt meet at the account and the second finds it cancelled.
   */
  async cancel(
    principal: Principal,
    receiptId: string,
    body: CancelReceiptDto,
  ): Promise<PaymentOutcome> {
    const context = await this.access.ofReceipt(principal, receiptId);
    const today = this.clock.todayIst();
    return this.database.transaction(context.tenant, async (tx) => {
      const seen = await this.receipts.find(tx, receiptId);
      if (!seen) throw AppException.notFound();
      const account = await this.accounts.find(tx, seen.fee_account_id, true);
      const receipt = await this.receipts.find(tx, receiptId, true);
      if (!account || !receipt) throw AppException.notFound();
      if (receipt.receipt_status === 0) throw AppException.conflict(ErrorCode.ALREADY_CANCELLED);
      const updated = await this.paid.set(
        tx,
        principal,
        account,
        toCents(account.paid_amount) - toCents(receipt.amount),
      );
      const cancelled = await this.receipts.update(tx, receipt.id, {
        receipt_status: 0,
        cancelled_at: this.clock.now(),
        cancelled_by: principal.personId,
        cancel_reason: body.reason.trim(),
        ...updateStamp(principal.personId),
      });
      await this.audit.record(tx, {
        action: 'fee_receipt.cancelled',
        institutionId: receipt.institution_id,
        societyId: receipt.society_id,
        entityType: 'fee_receipt',
        entityId: receipt.id,
        before: { receipt_status: 1, paid_amount: account.paid_amount },
        after: {
          receipt_status: 0,
          cancel_reason: cancelled.cancel_reason,
          paid_amount: updated.paid_amount,
        },
      });
      return paymentOutcome(
        cancelled,
        feeAccountResource(
          updated,
          await this.accounts.breakdown(tx, updated.id),
          await this.accounts.instalments(tx, [updated.id]),
          await this.accounts.receipts(tx, updated.id),
          today,
          false,
        ),
      );
    });
  }
}
