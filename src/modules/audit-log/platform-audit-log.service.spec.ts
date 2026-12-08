import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import type { CursorAt } from '../../common/pagination/pagination.js';
import {
  AuditLogReader,
  type AuditLogRepository,
  type AuditLogRow,
} from '../../platform/audit/index.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import { PlatformAuditLogService } from './platform-audit-log.service.js';

const superAdmin = { personId: 'sa-1', roleCode: 1, societyId: null } as unknown as Principal;
const owner = { personId: 'owner-1', roleCode: 2, societyId: 'society-1' } as unknown as Principal;

const row = (n: number): AuditLogRow =>
  ({
    id: `00000000-0000-7000-8000-00000000000${n.toString()}`,
    created_at: new Date('2026-12-05T06:00:00.000Z'),
    cursorAt: '2026-12-05T06:00:00.000000Z' as CursorAt,
    society_id: null,
    institution_id: null,
    actor_user_id: 'sa-1',
    actor_role_code: 1,
    actor_display_name: 'Super',
    via_support_access: false,
    action: 'society.create',
    entity_type: 'society',
    entity_id: null,
    outcome: 1,
    reason: null,
    request_id: null,
    old_values: null,
    new_values: null,
  }) as AuditLogRow;

function build(rows: AuditLogRow[] = [row(1)]) {
  const transaction = vi
    .fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>()
    .mockImplementation((_tenant, work) => work({} as Tx));
  const page = vi.fn<AuditLogRepository['page']>().mockResolvedValue(rows);
  const service = new PlatformAuditLogService(
    new AuditLogReader(
      { transaction } as unknown as DatabaseService,
      { page } as unknown as AuditLogRepository,
    ),
  );
  return { service, page, transaction };
}

describe('PlatformAuditLogService.list (PLT-37)', () => {
  it('reads as the platform operator with no Society, and passes every filter on', async () => {
    const { service, page, transaction } = build();
    await service.list(superAdmin, {
      limit: 10,
      societyId: 's',
      institutionId: 'i',
      actorId: 'a',
      actorRoleCode: 1,
      action: 'x.y',
      entityType: 't',
      entityId: 'e',
      from: '2026-12-05',
      to: '2026-12-06',
    });
    expect(transaction.mock.calls[0]![0]).toMatchObject({ roleCode: 1, personId: 'sa-1' });
    expect(page.mock.calls[0]![1]).toEqual({
      societyId: 's',
      institutionId: 'i',
      actorId: 'a',
      actorRoleCode: 1,
      action: 'x.y',
      entityType: 't',
      entityId: 'e',
      from: new Date('2026-12-04T18:30:00.000Z'),
      until: new Date('2026-12-06T18:30:00.000Z'),
    });
  });

  it('shows an entry with no Society', async () => {
    const { service } = build();
    const result = await service.list(superAdmin, { limit: 10 });
    expect(result.data).toEqual([
      expect.objectContaining({ societyId: null, action: 'society.create' }),
    ]);
  });

  it('is 403 for anyone who is not Super Admin, before anything is read', async () => {
    const { service, page } = build();
    await expect(service.list(owner, { limit: 10 })).rejects.toBeInstanceOf(AppException);
    expect(page).not.toHaveBeenCalled();
  });

  it('refuses a cursor made with another role filter', async () => {
    const { service } = build([row(1), row(2)]);
    const first = await service.list(superAdmin, { limit: 1, actorRoleCode: 1 });
    const cursor = (first.options.meta as { nextCursor: string }).nextCursor;
    await expect(
      service.list(superAdmin, { limit: 1, actorRoleCode: 2, cursor }),
    ).rejects.toBeInstanceOf(AppException);
    await expect(
      service.list(superAdmin, { limit: 1, actorRoleCode: 1, cursor }),
    ).resolves.toBeDefined();
  });
});
