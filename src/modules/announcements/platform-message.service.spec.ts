import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { IdempotencyService } from '../../platform/idempotency/index.js';
import type { PersonDirectory } from '../../platform/identity/index.js';
import { MAX_RECEIVERS, type Notifications } from '../../platform/notifications/index.js';
import type { InstitutionDirectory } from '../../platform/tenancy/index.js';
import type { AnnouncementPeople } from './announcement-people.js';
import type { PlatformMessageRepository } from './platform-message.repository.js';
import { PlatformMessageService } from './platform-message.service.js';

const id = (n: number) => `0198f0a0-0000-7000-8000-${n.toString().padStart(12, '0')}`;
const FIRST = id(1);
const SECOND = id(2);
const SCHOOL = id(3);
const NOW = new Date('2026-12-24T08:00:00.000Z');

const principal: Principal = {
  personId: id(100),
  sessionId: id(101),
  roleCode: 1,
  societyId: null,
  clientType: 'console',
  viaSupportAccess: false,
  displayName: null,
};

const body = (audienceType: number) => ({ audienceType, title: 'Maintenance', body: 'Sunday.' });

function build() {
  const tx = {} as Tx;
  const transaction = vi.fn<DatabaseService['transaction']>((_tenant, work) => work(tx));
  const insert = vi.fn<PlatformMessageRepository['insert']>().mockResolvedValue();
  const find = vi.fn<PlatformMessageRepository['find']>().mockResolvedValue({
    id: id(200),
    created_at: NOW,
    created_by: id(100),
    audience_type: 3,
    title: 'Maintenance',
    body: 'Sunday.',
    recipient_count: 5,
  });
  const page = vi.fn<PlatformMessageRepository['page']>().mockResolvedValue({ rows: [], total: 0 });
  const activeSocieties = vi.fn<InstitutionDirectory['activeSocieties']>().mockResolvedValue([
    { societyId: FIRST, institutionIds: [SCHOOL] },
    { societyId: SECOND, institutionIds: [] },
  ]);
  const people = {
    ownerUserIds: vi
      .fn<AnnouncementPeople['ownerUserIds']>()
      .mockImplementation((_tx, societyId) =>
        Promise.resolve(societyId === FIRST ? [id(10)] : [id(10), id(20)]),
      ),
    adminUserIds: vi.fn<AnnouncementPeople['adminUserIds']>().mockResolvedValue([id(10), id(11)]),
    teacherUserIds: vi.fn<AnnouncementPeople['teacherUserIds']>().mockResolvedValue([id(12)]),
    parentUserIds: vi.fn<AnnouncementPeople['parentUserIds']>().mockResolvedValue([id(13)]),
  };
  const run = vi.fn<IdempotencyService['run']>(async (_call, work) => (await work(tx)).result);
  const notify = vi.fn<Notifications['notify']>().mockResolvedValue(id(300));
  const record = vi.fn<AuditService['record']>().mockResolvedValue('audit-1');
  const describe = vi.fn<PersonDirectory['describe']>().mockResolvedValue(new Map());
  const service = new PlatformMessageService(
    { transaction } as unknown as DatabaseService,
    { insert, find, page } as unknown as PlatformMessageRepository,
    { activeSocieties } as unknown as InstitutionDirectory,
    people as unknown as AnnouncementPeople,
    { describe } as unknown as PersonDirectory,
    { run } as unknown as IdempotencyService,
    { notify } as unknown as Notifications,
    { record } as unknown as AuditService,
    new FixedClock(NOW.toISOString()),
  );
  const told = () =>
    notify.mock.calls.map(([, notice]) => ({
      societyId: notice.societyId,
      userIds: notice.receivers.map((receiver) => receiver.userId),
    }));
  return {
    service,
    transaction,
    insert,
    page,
    activeSocieties,
    people,
    run,
    notify,
    record,
    told,
    tx,
  };
}

describe('PlatformMessageService', () => {
  describe('send', () => {
    it.each([
      [1, [id(10)], [id(10), id(20)], 2],
      [2, [id(10), id(11), id(12)], [id(10), id(20)], 4],
      [3, [id(10), id(11), id(12), id(13)], [id(10), id(20)], 5],
    ])(
      'queues each Society’s audience %s, counting each person once',
      async (audience, first, second, count) => {
        const t = build();
        const answer = await t.service.send(principal, 'key', body(audience));
        expect(answer.data).toEqual({ id: expect.any(String), recipientCount: count });
        expect(t.told()).toEqual([
          { societyId: FIRST, userIds: first },
          { societyId: SECOND, userIds: second },
        ]);
        expect(t.insert).toHaveBeenCalledWith(
          t.tx,
          expect.objectContaining({
            audience_type: audience,
            recipient_count: count,
            created_by: id(100),
            created_at: NOW,
          }),
        );
        expect(t.record).toHaveBeenCalledWith(
          t.tx,
          expect.objectContaining({
            action: 'platform_message.send',
            societyId: null,
            institutionId: null,
          }),
        );
      },
    );

    it('reads and queues each Society as that Society', async () => {
      const t = build();
      await t.service.send(principal, 'key', body(3));
      expect(t.transaction).toHaveBeenCalledWith(
        { personId: id(100), roleCode: 1, societyId: FIRST, institutionIds: [SCHOOL] },
        expect.any(Function),
      );
    });

    it('splits a Society with more people than one notice may name', async () => {
      const t = build();
      t.people.ownerUserIds.mockResolvedValue(
        Array.from({ length: MAX_RECEIVERS + 1 }, (_, n) => id(1000 + n)),
      );
      t.activeSocieties.mockResolvedValue([{ societyId: FIRST, institutionIds: [] }]);
      await t.service.send(principal, 'key', body(1));
      expect(t.told().map((part) => part.userIds.length)).toEqual([MAX_RECEIVERS, 1]);
    });

    it('queues the stored message again when a key is replayed', async () => {
      const t = build();
      t.run.mockResolvedValue(ApiResult.accepted({ id: id(200), recipientCount: 5 }));
      await t.service.send(principal, 'key', body(1));
      expect(t.insert).not.toHaveBeenCalled();
      expect(t.notify).toHaveBeenCalledWith(
        t.tx,
        expect.objectContaining({ sourceKey: `platform:${id(200)}`, occurredAt: NOW }),
        id(100),
      );
    });

    it('refuses anyone but a Super Admin before reading anything', async () => {
      const t = build();
      await expect(
        t.service.send({ ...principal, roleCode: 2 }, 'key', body(1)),
      ).rejects.toMatchObject({ status: 403 });
      expect(t.transaction).not.toHaveBeenCalled();
    });
  });

  describe('list', () => {
    it('pages by offset and shows who sent each', async () => {
      const t = build();
      t.page.mockResolvedValue({
        rows: [
          {
            id: id(200),
            created_at: NOW,
            created_by: id(100),
            audience_type: 1,
            title: 'Price',
            body: 'New price.',
            recipient_count: 2,
          },
        ],
        total: 3,
      });
      const answer = await t.service.list(principal, { page: 2, limit: 1 });
      expect(t.page).toHaveBeenCalledWith(t.tx, 1, 1);
      expect(answer.data).toEqual([
        {
          id: id(200),
          audienceType: 1,
          title: 'Price',
          body: 'New price.',
          recipientCount: 2,
          createdBy: { id: id(100), displayName: 'Unknown', roleName: null },
          createdAt: NOW.toISOString(),
        },
      ]);
      expect(answer.options.meta).toMatchObject({ page: 2, totalItems: 3, totalPages: 3 });
    });
  });
});
