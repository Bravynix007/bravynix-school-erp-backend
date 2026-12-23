import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import type { ApiResult } from '../../common/http/api-result.js';
import type { OwnerInstitutionRates } from './price-rate.resource.js';
import { OwnerPriceRateService } from './owner-price-rate.service.js';

/** BIL-03: a Society Owner reads the rate per student of each Institution of their Society (PRD 3.2, 9.2). */
@ApiTags('Society: Platform dues')
@Controller('platform-price-rates')
export class OwnerPriceRateController {
  constructor(private readonly rates: OwnerPriceRateService) {}

  @Policy({
    roles: [RoleCode.SocietyOwner],
    scope: 'society',
    operationId: 'BIL-03',
    rule: 'The rate in force and the scheduled rates of each active Institution of the Owner’s own Society; open while the Owners are blocked',
    allowWhenBlocked: true,
  })
  @Get()
  list(@CurrentPrincipal() principal: Principal): Promise<ApiResult<OwnerInstitutionRates[]>> {
    return this.rates.list(principal);
  }
}
