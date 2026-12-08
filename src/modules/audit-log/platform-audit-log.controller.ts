import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { superAdminPolicy } from '../../common/auth/platform-policy.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { PlatformAuditLogFilterDto, type AuditLogResource } from '../../platform/audit/index.js';
import { PlatformAuditLogService } from './platform-audit-log.service.js';

/** PLT-37 (API design 9.2): the audit search of the Super Admin. */
@ApiTags('Platform: Audit')
@Controller('platform/audit-logs')
export class PlatformAuditLogController {
  constructor(private readonly audit: PlatformAuditLogService) {}

  @superAdminPolicy(
    'PLT-37',
    'Every entry of every Society and the platform’s own, newest first by cursor, narrowed by Society, Institution, person, role, action, record and days',
  )
  @Get()
  list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: PlatformAuditLogFilterDto,
  ): Promise<ApiResult<AuditLogResource[]>> {
    return this.audit.list(principal, query);
  }
}
