import { auditLogResource } from './audit-log.resource.js';
import type { AuditLogRow } from './audit-log.repository.js';

describe('auditLogResource', () => {
  it('shows who, what, when and the values, and never the address or the browser', () => {
    const row = {
      id: 'e1',
      created_at: new Date('2026-12-05T06:00:00.123Z'),
      society_id: 's1',
      institution_id: null,
      actor_user_id: 'u1',
      actor_role_code: 2,
      actor_display_name: 'Asha Rao',
      via_support_access: false,
      action: 'student.update',
      entity_type: 'student',
      entity_id: 'st1',
      outcome: 1,
      reason: null,
      request_id: 'r1',
      old_values: { firstName: 'Diya' },
      new_values: { firstName: 'Diya R' },
      ip_address: '10.0.0.1',
      user_agent: 'curl',
    } as unknown as Omit<AuditLogRow, 'cursorAt'>;
    const resource = auditLogResource(row);
    expect(resource).toEqual({
      id: 'e1',
      createdAt: '2026-12-05T06:00:00.123Z',
      societyId: 's1',
      institutionId: null,
      actor: { userId: 'u1', roleCode: 2, displayName: 'Asha Rao', viaSupportAccess: false },
      action: 'student.update',
      entityType: 'student',
      entityId: 'st1',
      outcome: 1,
      reason: null,
      requestId: 'r1',
      oldValues: { firstName: 'Diya' },
      newValues: { firstName: 'Diya R' },
    });
    expect(JSON.stringify(resource)).not.toMatch(/10\.0\.0\.1|curl/);
  });
});
