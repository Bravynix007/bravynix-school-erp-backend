import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { superAdminPolicy } from '../../common/auth/platform-policy.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { AiUsageQueryDto, UpdateAiSettingsDto } from './ai-usage.dto.js';
import type { AiUsageResource } from './ai-usage.resource.js';
import { AiUsageService } from './ai-usage.service.js';

/** PLT-46 and PLT-47 (API design 10.28a): Super Admin sees each school's AI use and keeps its cap. */
@ApiTags('Platform: AI usage')
@Controller('platform')
export class PlatformAiUsageController {
  constructor(private readonly usage: AiUsageService) {}

  @superAdminPolicy(
    'PLT-46',
    'Lists every active Institution with its AI use of a month, cap and estimated cost, the largest use first; counts and tokens only, never chat text',
  )
  @Get('ai-usage')
  list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: AiUsageQueryDto,
  ): Promise<ApiResult<AiUsageResource[]>> {
    return this.usage.list(principal, query);
  }

  @superAdminPolicy(
    'PLT-47',
    'Switches AI on or off for an Institution and sets its monthly question cap (null: the platform default); 404 unknown Institution, 409 VERSION_CONFLICT; audited; takes effect on the next question',
  )
  @Patch('institutions/:institutionId/ai-settings')
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('institutionId', UuidParamPipe) institutionId: string,
    @Body() body: UpdateAiSettingsDto,
  ): Promise<AiUsageResource> {
    return this.usage.update(principal, institutionId, body);
  }
}
