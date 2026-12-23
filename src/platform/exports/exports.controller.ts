import { Body, Controller, Get, Headers, Param, Post, Query } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { superAdminPolicy } from '../../common/auth/platform-policy.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { PageQueryDto } from '../../common/pagination/pagination.js';
import type { DownloadTicket } from '../files/index.js';
import { IDEMPOTENCY_HEADER } from '../idempotency/index.js';
import { StartExportDto } from './exports.dto.js';
import type { ExportResource } from './exports.resource.js';
import { ExportsService, type ExportStarted } from './exports.service.js';

/** PLT-38 and PLT-50 to PLT-52 (API design 9.2, 16): Super Admin's full Institution export. */
@ApiTags('Platform: Exports')
@Controller('platform')
export class ExportsController {
  constructor(private readonly exports: ExportsService) {}

  @superAdminPolicy(
    'PLT-38',
    'Starts a full export of one Institution of any Society, deactivated or not: one CSV per table in a ZIP that the worker writes, one run at a time for the Institution; a legal export adds the sensitive columns and needs an audited reason',
  )
  @ApiHeader({ name: IDEMPOTENCY_HEADER, required: true, description: 'A UUID; a retry reuses it' })
  @Post('institutions/:institutionId/exports')
  start(
    @CurrentPrincipal() principal: Principal,
    @Param('institutionId', UuidParamPipe) institutionId: string,
    @Headers(IDEMPOTENCY_HEADER) key: string | string[] | undefined,
    @Body() body: StartExportDto,
  ): Promise<ApiResult<ExportStarted>> {
    return this.exports.start(principal, institutionId, key, body);
  }

  @superAdminPolicy(
    'PLT-51',
    "Lists an Institution's full exports of the last 7 days, newest first",
  )
  @Get('institutions/:institutionId/exports')
  list(
    @CurrentPrincipal() principal: Principal,
    @Param('institutionId', UuidParamPipe) institutionId: string,
    @Query() query: PageQueryDto,
  ): Promise<ApiResult<ExportResource[]>> {
    return this.exports.list(principal, institutionId, query);
  }

  @superAdminPolicy(
    'PLT-50',
    'The status of a full Institution export: Queued, Running, Completed with its file and row counts, or Failed with the reason',
  )
  @Get('exports/:exportId')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('exportId', UuidParamPipe) exportId: string,
  ): Promise<ExportResource> {
    return this.exports.get(principal, exportId);
  }

  @superAdminPolicy(
    'PLT-52',
    'A five-minute link to the ZIP of a Completed full export; every link is audited',
  )
  @Get('exports/:exportId/download')
  download(
    @CurrentPrincipal() principal: Principal,
    @Param('exportId', UuidParamPipe) exportId: string,
  ): Promise<DownloadTicket> {
    return this.exports.download(principal, exportId);
  }
}
