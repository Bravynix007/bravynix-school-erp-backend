import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { AiReportsPageQueryDto } from './ai-report.dto.js';
import type { AiReportResource } from './ai-report.resource.js';
import { AiReportService } from './ai-report.service.js';

const READERS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];

/** AI-05 and AI-06 (API design 10.25): the reports an Owner or Admin may read, never with the chat copy (D7). */
@ApiTags('AI reports')
@Controller('ai-reports')
export class AiReportController {
  constructor(private readonly reports: AiReportService) {}

  @Policy({
    roles: READERS,
    scope: 'society',
    operationId: 'AI-05',
    rule: 'The reports of the caller’s scope (an Owner: the Society, an Admin: their Institutions), newest first by cursor, with the reason, comment, reported answer and status and never the chat copy; 404 for an Institution the caller does not reach',
  })
  @Get()
  list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: AiReportsPageQueryDto,
  ): Promise<ApiResult<AiReportResource[]>> {
    return this.reports.list(principal, query);
  }

  @Policy({
    roles: READERS,
    scope: 'society',
    operationId: 'AI-06',
    rule: 'One report of the caller’s scope without the chat copy; 404 for any other',
  })
  @Get(':reportId')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('reportId', UuidParamPipe) reportId: string,
  ): Promise<AiReportResource> {
    return this.reports.get(principal, reportId);
  }
}
