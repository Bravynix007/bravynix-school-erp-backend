import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import type { DownloadTicket } from '../../platform/files/index.js';
import { IDEMPOTENCY_HEADER } from '../../platform/idempotency/index.js';
import { CancelReceiptDto, RecordPaymentDto } from './fee-payment.dto.js';
import { FeePaymentService } from './fee-payment.service.js';
import type { FeeReceiptResource, PaymentOutcome } from './fee-receipt.resource.js';
import { FeeReceiptService } from './fee-receipt.service.js';

const WRITERS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];

/**
 * FEE-12 to FEE-15 (API design 10.20, 10.21): paying an account, and reading, cancelling and downloading a receipt
 * (PRD 8.4).
 */
@ApiTags('Fees')
@Controller()
export class FeePaymentController {
  constructor(
    private readonly payments: FeePaymentService,
    private readonly receipts: FeeReceiptService,
  ) {}

  @Policy({
    roles: WRITERS,
    scope: 'institution',
    operationId: 'FEE-12',
    rule: 'Records a payment against a student’s fee account and issues the next gap-free receipt number of the Institution’s year, in one transaction with the paid amount, the instalments and the audit; needs an Idempotency-Key; 422 AMOUNT_EXCEEDS_BALANCE, ACCOUNT_CLOSED, DATE_IN_FUTURE, DATE_OUTSIDE_CURRENT_YEAR, IDEMPOTENCY_KEY_REUSED; 409 IDEMPOTENCY_IN_PROGRESS',
  })
  @ApiHeader({ name: IDEMPOTENCY_HEADER, required: true, description: 'A UUID; a retry reuses it' })
  @Post('fee-accounts/:accountId/payments')
  record(
    @CurrentPrincipal() principal: Principal,
    @Headers(IDEMPOTENCY_HEADER) key: string | string[] | undefined,
    @Param('accountId', UuidParamPipe) accountId: string,
    @Body() body: RecordPaymentDto,
  ): Promise<ApiResult<PaymentOutcome>> {
    return this.payments.record(principal, key, accountId, body);
  }

  @Policy({
    roles: [...WRITERS, RoleCode.StudentParent],
    scope: 'institution',
    operationId: 'FEE-13',
    rule: 'Reads one fee receipt: an Owner or an Admin of its Institution, a parent for their own child’s only, without the note, the cancel reason and the proof (404 for another child, 403 CHILD_ACCESS_BLOCKED when blocked)',
  })
  @Get('fee-receipts/:receiptId')
  one(
    @CurrentPrincipal() principal: Principal,
    @Param('receiptId', UuidParamPipe) receiptId: string,
  ): Promise<FeeReceiptResource> {
    return this.receipts.one(principal, receiptId);
  }

  @Policy({
    roles: WRITERS,
    scope: 'institution',
    operationId: 'FEE-14',
    rule: 'Cancels a fee receipt with a reason: the receipt stays, the amount comes off what the student has paid and the instalments fill again; 409 ALREADY_CANCELLED',
  })
  @HttpCode(HttpStatus.OK)
  @Post('fee-receipts/:receiptId/cancel')
  cancel(
    @CurrentPrincipal() principal: Principal,
    @Param('receiptId', UuidParamPipe) receiptId: string,
    @Body() body: CancelReceiptDto,
  ): Promise<PaymentOutcome> {
    return this.receipts.cancel(principal, receiptId, body);
  }

  @Policy({
    roles: [...WRITERS, RoleCode.StudentParent],
    scope: 'institution',
    operationId: 'FEE-15',
    rule: 'A five-minute link that downloads the receipt PDF: an Owner or an Admin of its Institution, a parent for their own child’s receipt; 409 FILE_NOT_READY with Retry-After 5 while the worker draws it; a cancelled receipt still downloads',
  })
  @Get('fee-receipts/:receiptId/download')
  download(
    @CurrentPrincipal() principal: Principal,
    @Param('receiptId', UuidParamPipe) receiptId: string,
  ): Promise<DownloadTicket> {
    return this.receipts.download(principal, receiptId);
  }
}
