import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import {
  auditLogFilterKey,
  AuditLogReader,
  type AuditLogFilterDto,
  type AuditLogResource,
} from '../../platform/audit/index.js';
import { ScopeService } from '../../platform/tenancy/index.js';

/**
 * AUD-01 (API design 20.3, PRD 7.16): the audit log of the caller's Society, newest first, for its Owners. Row-level
 * security already limits `audit_logs` to the Owner role and the Society, so the filter on the Society is a second
 * lock, not the only one. What a Super Admin did in the Society is in it too: it is the Society's record.
 */
@Injectable()
export class AuditLogService {
  constructor(
    private readonly reader: AuditLogReader,
    private readonly scopes: ScopeService,
  ) {}

  async list(
    principal: Principal,
    query: AuditLogFilterDto,
  ): Promise<ApiResult<AuditLogResource[]>> {
    const scope = await this.scopes.forPrincipal(principal);
    const { societyId } = scope;
    if (societyId === null) throw AppException.forbidden();
    const tenant = query.institutionId
      ? (await this.scopes.requireInstitution(principal, query.institutionId)).tenant
      : scope.tenant;
    return this.reader.read(tenant, query, { societyId }, auditLogFilterKey(query, societyId));
  }
}
