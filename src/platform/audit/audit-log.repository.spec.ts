import { sqlRecorder } from '../../../test/support/sql-recorder.js';
import type { CursorAt } from '../../common/pagination/pagination.js';
import { AuditLogRepository } from './audit-log.repository.js';

describe('AuditLogRepository.page', () => {
  it('reads newest first by (created_at, id) and one row more than the page', async () => {
    const { tx, queries } = sqlRecorder();
    await new AuditLogRepository().page(tx, {}, undefined, 20);
    const { sql, parameters } = queries[0]!;
    expect(sql).toContain('from "audit_logs"');
    expect(sql).toContain('order by "created_at" desc, "id" desc');
    expect(sql).toContain('limit $1');
    expect(parameters).toEqual([21]);
    expect(sql).not.toContain('"ip_address"');
    expect(sql).not.toContain('"user_agent"');
  });

  it('leaves out the kinds of record it is told to, and keeps entries about no record', async () => {
    const { tx, queries } = sqlRecorder();
    await new AuditLogRepository().page(tx, { withoutEntityTypes: ['export_run'] }, undefined, 20);
    const { sql, parameters } = queries[0]!;
    expect(sql).toContain('("entity_type" is null or "entity_type" not in ($1))');
    expect(parameters).toEqual(['export_run', 21]);
  });

  it('narrows by each filter and by the cursor', async () => {
    const { tx, queries } = sqlRecorder();
    const from = new Date('2026-12-04T18:30:00.000Z');
    const until = new Date('2026-12-05T18:30:00.000Z');
    await new AuditLogRepository().page(
      tx,
      {
        societyId: 's',
        institutionId: 'i',
        actorId: 'a',
        actorRoleCode: 1,
        action: 'x.y',
        entityType: 't',
        entityId: 'e',
        from,
        until,
      },
      { createdAt: '2026-12-05T06:00:00.123456Z' as CursorAt, id: 'id-1' },
      5,
    );
    const { sql, parameters } = queries[0]!;
    for (const column of [
      'society_id',
      'institution_id',
      'actor_user_id',
      'actor_role_code',
      'action',
      'entity_type',
      'entity_id',
    ]) {
      expect(sql).toContain(`"${column}" = $`);
    }
    expect(sql).toContain('"created_at" >= $');
    expect(sql).toContain('"created_at" < $');
    expect(sql).toContain('("created_at", "id") < ($');
    expect(parameters).toEqual(
      expect.arrayContaining(['s', 'i', 'a', 1, 'x.y', 't', 'e', from, until, 6]),
    );
  });
});
