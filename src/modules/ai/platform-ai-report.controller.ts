import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { superAdminPolicy } from '../../common/auth/platform-policy.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { ChangeAiReportStatusDto, PlatformAiReportsQueryDto } from './ai-report.dto.js';
import type { PlatformAiReportDetail, PlatformAiReportResource } from './ai-report.resource.js';
import { AiReportService } from './ai-report.service.js';

/** PLT-34 to PLT-36 (API design 10.28): Super Admin reads every report with its chat copy and moves its status. */
@ApiTags('Platform: AI reports')
@Controller('platform')
export class PlatformAiReportController {
  constructor(private readonly reports: AiReportService) {}

  @superAdminPolicy(
    'PLT-34',
    'Lists every AI report with its Society and Institution, newest first by cursor, filtered by status, Society or Institution; the chat copy is left to PLT-35',
  )
  @Get('ai-reports')
  list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: PlatformAiReportsQueryDto,
  ): Promise<ApiResult<PlatformAiReportResource[]>> {
    return this.reports.platformList(principal, query);
  }

  @superAdminPolicy(
    'PLT-35',
    'Reads one AI report with the chat copy (only Super Admin sees it); the copy is gone once the report is resolved',
  )
  @Get('ai-reports/:reportId')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('reportId', UuidParamPipe) reportId: string,
  ): Promise<PlatformAiReportDetail> {
    return this.reports.platformGet(principal, reportId);
  }

  @superAdminPolicy(
    'PLT-36',
    'Moves an AI report to In review or Resolved (needs a note, clears the answer and the chat copy, final); 409 VERSION_CONFLICT, 409 INVALID_STATE; audited',
  )
  @Post('ai-reports/:reportId/status')
  changeStatus(
    @CurrentPrincipal() principal: Principal,
    @Param('reportId', UuidParamPipe) reportId: string,
    @Body() body: ChangeAiReportStatusDto,
  ): Promise<PlatformAiReportDetail> {
    return this.reports.changeStatus(principal, reportId, body);
  }
}
