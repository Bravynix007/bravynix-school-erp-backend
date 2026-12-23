import { Injectable } from '@nestjs/common';
import type { Selectable } from 'kysely';
import {
  beforeCursor,
  cursorTimestamp,
  type CursorAt,
  type CursorPosition,
} from '../../common/pagination/pagination.js';
import type { Tx } from '../database/index.js';
import type { AuditLogsTable } from './audit.tables.js';

/** One entry as a page reads it, with its position for the next cursor. */
export type AuditLogRow = Pick<
  Selectable<AuditLogsTable>,
  | 'id'
  | 'created_at'
  | 'society_id'
  | 'institution_id'
  | 'actor_user_id'
  | 'actor_role_code'
  | 'actor_display_name'
  | 'via_support_access'
  | 'action'
  | 'entity_type'
  | 'entity_id'
  | 'outcome'
  | 'reason'
  | 'request_id'
  | 'old_values'
  | 'new_values'
> & { cursorAt: CursorAt };

/** What a page of the log is narrowed by. Dates are instants: the service turns calendar days into them. */
export interface AuditLogFilter {
  societyId?: string | undefined;
  institutionId?: string | undefined;
  actorId?: string | undefined;
  actorRoleCode?: number | undefined;
  action?: string | undefined;
  entityType?: string | undefined;
  entityId?: string | undefined;
  /** Entries about these kinds of record are left out. */
  withoutEntityTypes?: readonly string[] | undefined;
  /** Inclusive. */
  from?: Date | undefined;
  /** Exclusive. */
  until?: Date | undefined;
}

/**
 * Reads `audit_logs` newest first (API design 20.3). What a caller sees is decided by row-level security in the
 * transaction they pass: an Owner reads their Society, a Super Admin reads all.
 */
@Injectable()
export class AuditLogRepository {
  /** A page, one row more than `limit` so the page knows whether there is a next. */
  page(
    tx: Tx,
    filter: AuditLogFilter,
    after: CursorPosition | undefined,
    limit: number,
  ): Promise<AuditLogRow[]> {
    let query = tx
      .selectFrom('audit_logs')
      .select([
        'id',
        'created_at',
        'society_id',
        'institution_id',
        'actor_user_id',
        'actor_role_code',
        'actor_display_name',
        'via_support_access',
        'action',
        'entity_type',
        'entity_id',
        'outcome',
        'reason',
        'request_id',
        'old_values',
        'new_values',
        cursorTimestamp('created_at').as('cursorAt'),
      ]);
    if (filter.societyId !== undefined) query = query.where('society_id', '=', filter.societyId);
    if (filter.institutionId !== undefined) {
      query = query.where('institution_id', '=', filter.institutionId);
    }
    if (filter.actorId !== undefined) query = query.where('actor_user_id', '=', filter.actorId);
    if (filter.actorRoleCode !== undefined) {
      query = query.where('actor_role_code', '=', filter.actorRoleCode);
    }
    if (filter.action !== undefined) query = query.where('action', '=', filter.action);
    if (filter.entityType !== undefined) {
      query = query.where('entity_type', '=', filter.entityType);
    }
    if (filter.entityId !== undefined) query = query.where('entity_id', '=', filter.entityId);
    const without = filter.withoutEntityTypes;
    if (without) {
      // An entry about no record at all stays: `not in` alone would drop it.
      query = query.where((eb) =>
        eb.or([eb('entity_type', 'is', null), eb('entity_type', 'not in', without)]),
      );
    }
    if (filter.from) query = query.where('created_at', '>=', filter.from);
    if (filter.until) query = query.where('created_at', '<', filter.until);
    if (after) query = query.where(beforeCursor(after));
    return query
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
  }
}
