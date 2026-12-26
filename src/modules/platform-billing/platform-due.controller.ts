import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { superAdminPolicy } from '../../common/auth/platform-policy.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { VersionedStatedReasonDto } from '../../common/validation/reason.dto.js';
import { VersionDto } from '../../common/validation/version.dto.js';
import type { FileLinks } from '../../platform/files/index.js';
import { IDEMPOTENCY_HEADER } from '../../platform/idempotency/index.js';
import {
  DueQuoteQueryDto,
  ListDuesQueryDto,
  MarkDuePaidDto,
  PaymentDto,
  RaiseDueDto,
  UpdateDueDto,
} from './due.dto.js';
import type { DueQuote, DueResource, DueSummary } from './due.resource.js';
import { DueService } from './due.service.js';

/**
 * PLT-24 to PLT-30 and PLT-68 to PLT-72: Super Admin quotes, raises, reads, edits, settles and cancels the dues of
 * Institutions, puts a wrong payment right and looks after its receipt (PRD 9.3).
 */
@ApiTags('Platform: Dues')
@Controller('platform')
export class PlatformDueController {
  constructor(private readonly dues: DueService) {}

  @superAdminPolicy(
    'PLT-24',
    "Prefills a due: the automatic student count and the rate in force on the period's first day",
  )
  @Get('institutions/:institutionId/due-quote')
  quote(
    @CurrentPrincipal() principal: Principal,
    @Param('institutionId', UuidParamPipe) institutionId: string,
    @Query() query: DueQuoteQueryDto,
  ): Promise<DueQuote> {
    return this.dues.quote(principal, institutionId, query);
  }

  @superAdminPolicy(
    'PLT-25',
    'Lists dues across Societies, filtered by Society, Institution or status',
  )
  @Get('dues')
  list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: ListDuesQueryDto,
  ): Promise<ApiResult<DueSummary[]>> {
    return this.dues.list(principal, query);
  }

  @superAdminPolicy(
    'PLT-26',
    'Raises a due with the rate frozen at the period start and emails the Society Owners',
  )
  @ApiHeader({ name: IDEMPOTENCY_HEADER, required: true, description: 'A UUID; a retry reuses it' })
  @Post('dues')
  raise(
    @CurrentPrincipal() principal: Principal,
    @Headers(IDEMPOTENCY_HEADER) key: string | string[] | undefined,
    @Body() body: RaiseDueDto,
  ): Promise<ApiResult<DueResource>> {
    return this.dues.raise(principal, key, body);
  }

  @superAdminPolicy('PLT-27', 'Reads one due with its frozen rate, amounts, notes and payment')
  @Get('dues/:dueId')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('dueId', UuidParamPipe) dueId: string,
  ): Promise<DueResource> {
    return this.dues.get(principal, dueId);
  }

  @superAdminPolicy('PLT-28', 'Edits a due while it is still Due; the amounts are worked out again')
  @Patch('dues/:dueId')
  edit(
    @CurrentPrincipal() principal: Principal,
    @Param('dueId', UuidParamPipe) dueId: string,
    @Body() body: UpdateDueDto,
  ): Promise<DueResource> {
    return this.dues.edit(principal, dueId, body);
  }

  @superAdminPolicy('PLT-29', 'Records the payment of a due: the date, the mode and a reference')
  @Post('dues/:dueId/mark-paid')
  markPaid(
    @CurrentPrincipal() principal: Principal,
    @Param('dueId', UuidParamPipe) dueId: string,
    @Body() body: MarkDuePaidDto,
  ): Promise<DueResource> {
    return this.dues.markPaid(principal, dueId, body);
  }

  @superAdminPolicy('PLT-30', 'Cancels a due that is still Due, with a reason')
  @Post('dues/:dueId/cancel')
  cancel(
    @CurrentPrincipal() principal: Principal,
    @Param('dueId', UuidParamPipe) dueId: string,
    @Body() body: VersionedStatedReasonDto,
  ): Promise<DueResource> {
    return this.dues.cancel(principal, dueId, body);
  }

  @superAdminPolicy(
    'PLT-70',
    'Corrects the date, the mode and the reference of a Paid due’s payment; 409 INVALID_STATE for a due that is not Paid',
  )
  @Put('dues/:dueId/payment')
  correctPayment(
    @CurrentPrincipal() principal: Principal,
    @Param('dueId', UuidParamPipe) dueId: string,
    @Body() body: PaymentDto,
  ): Promise<DueResource> {
    return this.dues.correctPayment(principal, dueId, body);
  }

  @superAdminPolicy(
    'PLT-71',
    'Undoes the payment of a Paid due, which is Due again; its receipt and payment proof are removed',
  )
  @Post('dues/:dueId/undo-payment')
  undoPayment(
    @CurrentPrincipal() principal: Principal,
    @Param('dueId', UuidParamPipe) dueId: string,
    @Body() body: VersionDto,
  ): Promise<DueResource> {
    return this.dues.undoPayment(principal, dueId, body.version);
  }

  @superAdminPolicy(
    'PLT-72',
    'Gives five-minute links to look at the receipt of a Paid due and to save it; 404 once it is taken back',
  )
  @Get('dues/:dueId/receipt')
  receipt(
    @CurrentPrincipal() principal: Principal,
    @Param('dueId', UuidParamPipe) dueId: string,
  ): Promise<FileLinks> {
    return this.dues.receiptLinks(principal, dueId);
  }

  @superAdminPolicy(
    'PLT-68',
    'Takes the receipt of a Paid due back, so the Society is not given it; 404 when already taken back',
  )
  @Delete('dues/:dueId/receipt')
  withdrawReceipt(
    @CurrentPrincipal() principal: Principal,
    @Param('dueId', UuidParamPipe) dueId: string,
  ): Promise<DueResource> {
    return this.dues.withdrawReceipt(principal, dueId);
  }

  @superAdminPolicy('PLT-69', 'Issues the receipt of a Paid due again after it was taken back')
  @Post('dues/:dueId/receipt')
  issueReceipt(
    @CurrentPrincipal() principal: Principal,
    @Param('dueId', UuidParamPipe) dueId: string,
  ): Promise<DueResource> {
    return this.dues.issueReceipt(principal, dueId);
  }
}
