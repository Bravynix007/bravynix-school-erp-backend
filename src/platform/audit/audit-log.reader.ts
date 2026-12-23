import { Injectable } from '@nestjs/common';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { cursorMeta, decodeCursor } from '../../common/pagination/pagination.js';
import { DatabaseService, type TenantContext } from '../database/index.js';
import type { AuditLogFilterDto } from './audit-log.dto.js';
import { auditLogDays } from './audit-log-filter.js';
import { AuditLogRepository } from './audit-log.repository.js';
import { auditLogResource, schoolView, type AuditLogResource } from './audit-log.resource.js';
import { PLATFORM_ONLY_ENTITY_TYPES } from './platform-only-fields.js';

/** What a reader narrows by beyond the request's own filters: the Society, and for a Super Admin the role. */
export interface AuditLogNarrowing {
  societyId?: string;
  actorRoleCode?: number;
}

/**
 * One page of the audit log as AUD-01 and PLT-37 answer it (API design 9.2, 20.3): the days of the request, the cursor
 * checked against [key], the page read in a transaction of the caller's [tenant], and the entries as the API shows
 * them. A service only chooses its tenant, what it narrows by and the key of its cursor. Anyone but a Super Admin
 * gets the school's view of the log.
 */
@Injectable()
export class AuditLogReader {
  constructor(
    private readonly database: DatabaseService,
    private readonly log: AuditLogRepository,
  ) {}

  async read(
    tenant: TenantContext,
    query: AuditLogFilterDto,
    narrowing: AuditLogNarrowing,
    key: Record<string, unknown>,
  ): Promise<ApiResult<AuditLogResource[]>> {
    const { from, until } = auditLogDays(query);
    const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor, key);
    const forSchool = tenant.roleCode !== RoleCode.SuperAdmin;
    const rows = await this.database.transaction(tenant, (tx) =>
      this.log.page(
        tx,
        {
          societyId: narrowing.societyId,
          institutionId: query.institutionId,
          actorId: query.actorId,
          actorRoleCode: narrowing.actorRoleCode,
          action: query.action,
          entityType: query.entityType,
          entityId: query.entityId,
          withoutEntityTypes: forSchool ? PLATFORM_ONLY_ENTITY_TYPES : undefined,
          from,
          until,
        },
        after,
        query.limit,
      ),
    );
    const { items, meta } = cursorMeta(rows, query.limit, key);
    const entries = items.map(auditLogResource);
    return ApiResult.list(forSchool ? entries.map(schoolView) : entries, meta);
  }
}
