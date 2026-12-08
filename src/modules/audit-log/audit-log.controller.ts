import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { AuditLogFilterDto, type AuditLogResource } from '../../platform/audit/index.js';
import { AuditLogService } from './audit-log.service.js';

/** AUD-01 (API design 9.10): the audit log of a Society, for its Owners alone (PRD 7.16). */
@ApiTags('Audit')
@Controller('audit-logs')
export class AuditLogController {
  constructor(private readonly audit: AuditLogService) {}

  @Policy({
    roles: [RoleCode.SocietyOwner],
    scope: 'society',
    operationId: 'AUD-01',
    rule: 'Every entry of the caller’s Society newest first by cursor, narrowed by Institution, person, action, record and days; an Institution the caller does not reach is 404',
  })
  @Get()
  list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: AuditLogFilterDto,
  ): Promise<ApiResult<AuditLogResource[]>> {
    return this.audit.list(principal, query);
  }
}
