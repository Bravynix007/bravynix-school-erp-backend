import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { FeeAccountQueryDto, FeeSummaryQueryDto } from './fee-read.dto.js';
import type { FeeAccountResource, FeeSummaryResource } from './fee-read.resource.js';
import { FeeReadService } from './fee-read.service.js';

/** FEE-06 and FEE-07 (API design 9.9, 10.19): the fees of a class, and a student's Fees tab (PRD 8.1, 8.3). */
@ApiTags('Fees')
@Controller()
export class FeeReadController {
  constructor(private readonly reads: FeeReadService) {}

  @Policy({
    roles: [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin],
    scope: 'institution',
    operationId: 'FEE-06',
    rule: 'The fees of a class or section in a year: the tiles (students, total fees, paid, pending) over every active student, and a page of the students with their own total, paid and balance; a student no structure bills has no account and adds nothing to the tiles',
  })
  @Get('fees/summary')
  summary(
    @CurrentPrincipal() principal: Principal,
    @Query() query: FeeSummaryQueryDto,
  ): Promise<ApiResult<FeeSummaryResource>> {
    return this.reads.summary(principal, query);
  }

  @Policy({
    roles: [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin, RoleCode.StudentParent],
    scope: 'institution',
    operationId: 'FEE-07',
    rule: 'A student’s Fees tab for a year: summary, breakdown, instalments with their status today, receipts; the years to choose among (those the student has an account in, closed ones too, and the current one) come in `meta.years`, with or without an account; 200 with no data and code NO_FEE_STRUCTURE when no structure bills the student; an Owner or an Admin of the Institution, a parent for their own child only, without the concession note and the receipts’ notes (404 for another child, 403 CHILD_ACCESS_BLOCKED when blocked); a teacher is 403',
  })
  @Get('students/:studentId/fee-account')
  accountOf(
    @CurrentPrincipal() principal: Principal,
    @Param('studentId', UuidParamPipe) studentId: string,
    @Query() query: FeeAccountQueryDto,
  ): Promise<ApiResult<FeeAccountResource | null>> {
    return this.reads.accountOf(principal, studentId, query);
  }
}
