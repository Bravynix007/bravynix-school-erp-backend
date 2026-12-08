import type { AuditLogRow } from './audit-log.repository.js';

/**
 * One entry of the audit log (AUD-01, PLT-37; API design 20.3): who did what, when, with the values before and after.
 * The address and browser of the caller are kept but never shown. `actor.displayName` is the name the person had when
 * they acted, so a later rename does not rewrite history.
 */
export interface AuditLogResource {
  id: string;
  createdAt: string;
  societyId: string | null;
  institutionId: string | null;
  actor: {
    userId: string | null;
    roleCode: number | null;
    displayName: string | null;
    viaSupportAccess: boolean;
  };
  action: string;
  entityType: string | null;
  entityId: string | null;
  /** 1 Success, 2 Denied, 3 Failed (DDD 9.12). */
  outcome: number;
  reason: string | null;
  requestId: string | null;
  oldValues: unknown;
  newValues: unknown;
}

export function auditLogResource(row: Omit<AuditLogRow, 'cursorAt'>): AuditLogResource {
  return {
    id: row.id,
    createdAt: row.created_at.toISOString(),
    societyId: row.society_id,
    institutionId: row.institution_id,
    actor: {
      userId: row.actor_user_id,
      roleCode: row.actor_role_code,
      displayName: row.actor_display_name,
      viaSupportAccess: row.via_support_access,
    },
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    outcome: row.outcome,
    reason: row.reason,
    requestId: row.request_id,
    oldValues: row.old_values,
    newValues: row.new_values,
  };
}
