import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { cursorMeta, decodeCursor } from '../../common/pagination/pagination.js';
import {
  auditLogDays,
  auditLogFilterKey,
  auditLogResource,
  AuditLogRepository,
  type AuditLogFilterDto,
  type AuditLogResource,
} from '../../platform/audit/index.js';
import { DatabaseService } from '../../platform/database/index.js';
import { ScopeService } from '../../platform/tenancy/index.js';

/**
 * AUD-01 (API design 20.3, PRD 7.16): the audit log of the caller's Society, newest first, for its Owners. Row-level
 * security already limits `audit_logs` to the Owner role and the Society, so the filter on the Society is a second
 * lock, not the only one. What a Super Admin did in the Society is in it too: it is the Society's record.
 */
@Injectable()
export class AuditLogService {
  constructor(
    private readonly database: DatabaseService,
    private readonly log: AuditLogRepository,
    private readonly scopes: ScopeService,
  ) {}

  async list(
    principal: Principal,
    query: AuditLogFilterDto,
  ): Promise<ApiResult<AuditLogResource[]>> {
    const scope = await this.scopes.forPrincipal(principal);
    if (scope.societyId === null) throw AppException.forbidden();
    const tenant = query.institutionId
      ? (await this.scopes.requireInstitution(principal, query.institutionId)).tenant
      : scope.tenant;
    const { from, until } = auditLogDays(query);
    const key = auditLogFilterKey(query, scope.societyId);
    const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor, key);
    const rows = await this.database.transaction(tenant, (tx) =>
      this.log.page(
        tx,
        {
          societyId: scope.societyId ?? undefined,
          institutionId: query.institutionId,
          actorId: query.actorId,
          action: query.action,
          entityType: query.entityType,
          entityId: query.entityId,
          from,
          until,
        },
        after,
        query.limit,
      ),
    );
    const { items, meta } = cursorMeta(rows, query.limit, key);
    return ApiResult.list(items.map(auditLogResource), meta);
  }
}
