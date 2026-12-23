import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { ApiResult } from '../../common/http/api-result.js';
import {
  auditLogFilterKey,
  AuditLogReader,
  type AuditLogResource,
  type PlatformAuditLogFilterDto,
} from '../../platform/audit/index.js';
import { platformTenant } from '../../platform/database/index.js';

/**
 * PLT-37 (API design 9.2, PRD 7.16): the audit search of the Super Admin, newest first. It reaches every Society and
 * the entries that have no Society (a login, a platform action), narrowed by Society, Institution, person, the role
 * of the person, action, record and days. The entry has the shape the Owner reads in AUD-01, with every value the log
 * holds. A Society or Institution that does not exist narrows to nothing: a search is not a lookup.
 */
@Injectable()
export class PlatformAuditLogService {
  constructor(private readonly reader: AuditLogReader) {}

  async list(
    principal: Principal,
    query: PlatformAuditLogFilterDto,
  ): Promise<ApiResult<AuditLogResource[]>> {
    const key = {
      ...auditLogFilterKey(query, query.societyId ?? null),
      actorRoleCode: query.actorRoleCode ?? null,
    };
    return await this.reader.read(
      platformTenant(principal),
      query,
      { societyId: query.societyId, actorRoleCode: query.actorRoleCode },
      key,
    );
  }
}
