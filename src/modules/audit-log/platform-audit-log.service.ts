import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { cursorMeta, decodeCursor } from '../../common/pagination/pagination.js';
import {
  auditLogDays,
  auditLogFilterKey,
  auditLogResource,
  AuditLogRepository,
  type AuditLogResource,
  type PlatformAuditLogFilterDto,
} from '../../platform/audit/index.js';
import { DatabaseService, platformTenant } from '../../platform/database/index.js';

/**
 * PLT-37 (API design 9.2, PRD 7.16): the audit search of the Super Admin, newest first. It reaches every Society and
 * the entries that have no Society (a login, a platform action), narrowed by Society, Institution, person, the role
 * of the person, action, record and days. The entry is the one the Owner reads in AUD-01. A Society or Institution
 * that does not exist narrows to nothing: a search is not a lookup.
 */
@Injectable()
export class PlatformAuditLogService {
  constructor(
    private readonly database: DatabaseService,
    private readonly log: AuditLogRepository,
  ) {}

  async list(
    principal: Principal,
    query: PlatformAuditLogFilterDto,
  ): Promise<ApiResult<AuditLogResource[]>> {
    const tenant = platformTenant(principal);
    const { from, until } = auditLogDays(query);
    const key = {
      ...auditLogFilterKey(query, query.societyId ?? null),
      actorRoleCode: query.actorRoleCode ?? null,
    };
    const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor, key);
    const rows = await this.database.transaction(tenant, (tx) =>
      this.log.page(
        tx,
        {
          societyId: query.societyId,
          institutionId: query.institutionId,
          actorId: query.actorId,
          actorRoleCode: query.actorRoleCode,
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
