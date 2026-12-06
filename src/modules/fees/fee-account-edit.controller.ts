import { Body, Controller, Delete, Param, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import {
  RevertConcessionQueryDto,
  SetCategoryDiscountDto,
  SetConcessionDto,
  SetInstalmentsDto,
} from './fee-account-edit.dto.js';
import { FeeAccountEditService } from './fee-account-edit.service.js';
import type { FeeAccountResource } from './fee-read.resource.js';

const WRITERS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];

/** FEE-08 to FEE-11 (API design 9.9, "As built (Phase 7 B4)"): what an admin changes on one student's account (PRD 8.4). */
@ApiTags('Fees')
@Controller('fee-accounts/:accountId')
export class FeeAccountEditController {
  constructor(private readonly edits: FeeAccountEditService) {}

  @Policy({
    roles: WRITERS,
    scope: 'institution',
    operationId: 'FEE-08',
    rule: 'Sets the extra concession of a student’s fee account and its note (Modify Fees); versioned; 422 DISCOUNT_EXCEEDS_TOTAL above what the lines leave to pay, 422 WOULD_OVERPAY below what the student has paid; answers the account as FEE-07 does',
  })
  @Put('concession')
  setConcession(
    @CurrentPrincipal() principal: Principal,
    @Param('accountId', UuidParamPipe) accountId: string,
    @Body() body: SetConcessionDto,
  ): Promise<FeeAccountResource> {
    return this.edits.setConcession(principal, accountId, body);
  }

  @Policy({
    roles: WRITERS,
    scope: 'institution',
    operationId: 'FEE-09',
    rule: 'Reverts the extra concession of a student’s fee account to nothing; the version is sent in the query; answers the account as FEE-07 does',
  })
  @Delete('concession')
  revertConcession(
    @CurrentPrincipal() principal: Principal,
    @Param('accountId', UuidParamPipe) accountId: string,
    @Query() query: RevertConcessionQueryDto,
  ): Promise<FeeAccountResource> {
    return this.edits.revertConcession(principal, accountId, query.version);
  }

  @Policy({
    roles: WRITERS,
    scope: 'institution',
    operationId: 'FEE-10',
    rule: 'Sets what one student is given off one category of their fee account; versioned; 422 DISCOUNT_EXCEEDS_TOTAL above what the category still costs and the account has left to pay, 404 for a category the account has no line for',
  })
  @Put('lines/:categoryId/discount')
  setCategoryDiscount(
    @CurrentPrincipal() principal: Principal,
    @Param('accountId', UuidParamPipe) accountId: string,
    @Param('categoryId', UuidParamPipe) categoryId: string,
    @Body() body: SetCategoryDiscountDto,
  ): Promise<FeeAccountResource> {
    return this.edits.setCategoryDiscount(principal, accountId, categoryId, body);
  }

  @Policy({
    roles: WRITERS,
    scope: 'institution',
    operationId: 'FEE-11',
    rule: 'Sets the amount of every instalment of a student’s fee account; versioned; 422 INSTALMENTS_DONT_ADD_UP unless they add up to the total payable; what is paid fills the oldest instalment first',
  })
  @Put('instalments')
  setInstalments(
    @CurrentPrincipal() principal: Principal,
    @Param('accountId', UuidParamPipe) accountId: string,
    @Body() body: SetInstalmentsDto,
  ): Promise<FeeAccountResource> {
    return this.edits.setInstalments(principal, accountId, body);
  }
}
