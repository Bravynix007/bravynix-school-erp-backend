import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { encodeCursor, type CursorAt } from '../../common/pagination/pagination.js';
import {
  AuditLogReader,
  type AuditLogRepository,
  type AuditLogRow,
} from '../../platform/audit/index.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { RequestScope, ScopeService } from '../../platform/tenancy/index.js';
import { AuditLogService } from './audit-log.service.js';

const owner = { personId: 'owner-1', roleCode: 2, societyId: 'society-1' } as unknown as Principal;
const tenant = { societyId: 'society-1', institutionIds: ['inst-1'], roleCode: 2 };

const row = (n: number): AuditLogRow =>
  ({
    id: `00000000-0000-7000-8000-00000000000${n.toString()}`,
    created_at: new Date('2026-12-05T06:00:00.000Z'),
    cursorAt: '2026-12-05T06:00:00.000000Z' as CursorAt,
    society_id: 'society-1',
    institution_id: null,
    actor_user_id: 'owner-1',
    actor_role_code: 2,
    actor_display_name: 'Asha',
    via_support_access: false,
    action: 'student.create',
    entity_type: 'student',
    entity_id: null,
    outcome: 1,
    reason: null,
    request_id: null,
    old_values: null,
    new_values: null,
  }) as AuditLogRow;

function build(societyId: string | null = 'society-1', rows: AuditLogRow[] = [row(1)]) {
  const transaction = vi
    .fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>()
    .mockImplementation((_tenant, work) => work({} as Tx));
  const page = vi.fn<AuditLogRepository['page']>().mockResolvedValue(rows);
  const forPrincipal = vi
    .fn<ScopeService['forPrincipal']>()
    .mockResolvedValue({ societyId, tenant } as unknown as RequestScope);
  const requireInstitution = vi.fn<ScopeService['requireInstitution']>().mockResolvedValue({
    tenant: { ...tenant, institutionIds: ['inst-2'] },
  } as unknown as Awaited<ReturnType<ScopeService['requireInstitution']>>);
  const reader = new AuditLogReader(
    { transaction } as unknown as DatabaseService,
    { page } as unknown as AuditLogRepository,
  );
  const service = new AuditLogService(reader, {
    forPrincipal,
    requireInstitution,
  } as unknown as ScopeService);
  return { service, page, transaction, requireInstitution };
}

describe('AuditLogService.list (AUD-01)', () => {
  it('reads the caller’s Society in their own context', async () => {
    const { service, page, transaction } = build();
    const result = await service.list(owner, { limit: 20 });
    expect(transaction.mock.calls[0]![0]).toBe(tenant);
    expect(page.mock.calls[0]![1]).toMatchObject({ societyId: 'society-1' });
    expect(page.mock.calls[0]![3]).toBe(20);
    expect(result.data).toHaveLength(1);
    expect(result.options.meta).toMatchObject({ hasMore: false, nextCursor: null });
  });

  it('is 403 for a session with no Society', async () => {
    const { service, page } = build(null);
    await expect(service.list(owner, { limit: 20 })).rejects.toBeInstanceOf(AppException);
    expect(page).not.toHaveBeenCalled();
  });

  it('reads an Institution in the context the scope gives for it, and narrows to it', async () => {
    const { service, page, requireInstitution, transaction } = build();
    await service.list(owner, { limit: 20, institutionId: 'inst-2' });
    expect(requireInstitution).toHaveBeenCalledWith(owner, 'inst-2');
    expect(transaction.mock.calls[0]![0]).toMatchObject({ institutionIds: ['inst-2'] });
    expect(page.mock.calls[0]![1]).toMatchObject({ institutionId: 'inst-2' });
  });

  it('turns days into instants and passes every filter on', async () => {
    const { service, page } = build();
    await service.list(owner, {
      limit: 5,
      actorId: 'a',
      action: 'x.y',
      entityType: 't',
      entityId: 'e',
      from: '2026-12-05',
      to: '2026-12-05',
    });
    expect(page.mock.calls[0]![1]).toEqual({
      societyId: 'society-1',
      institutionId: undefined,
      actorId: 'a',
      action: 'x.y',
      entityType: 't',
      entityId: 'e',
      withoutEntityTypes: ['export_run', 'platform_due_proof'],
      from: new Date('2026-12-04T18:30:00.000Z'),
      until: new Date('2026-12-05T18:30:00.000Z'),
    });
  });

  it('offers a next cursor when the page is full, and refuses one made with other filters', async () => {
    const { service } = build('society-1', [row(1), row(2)]);
    const result = await service.list(owner, { limit: 1 });
    expect(result.options.meta).toMatchObject({ hasMore: true });
    const cursor = (result.options.meta as { nextCursor: string }).nextCursor;
    await expect(service.list(owner, { limit: 1, action: 'x.y', cursor })).rejects.toBeInstanceOf(
      AppException,
    );
    const made = encodeCursor(
      { createdAt: '2026-12-05T06:00:00.000000Z' as CursorAt, id: row(1).id },
      {
        societyId: 'society-1',
        institutionId: null,
        actorId: null,
        action: null,
        entityType: null,
        entityId: null,
        from: null,
        to: null,
      },
    );
    await expect(service.list(owner, { limit: 1, cursor: made })).resolves.toBeDefined();
  });
});
