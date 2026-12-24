import type { Principal } from '../../common/auth/access-token-verifier.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../audit/index.js';
import type { DatabaseService } from '../database/index.js';
import type { PersonDirectory } from '../identity/index.js';
import type { AppVersionRepository, AppVersionRow } from './app-version.repository.js';
import { AppVersionService, GATE_CACHE_MS } from './app-version.service.js';

type Reader = (...args: never[]) => Promise<unknown>;

const superAdmin = { personId: 'sa-1', roleCode: 1 } as unknown as Principal;
const APK = 'https://downloads.example/app.apk';

function row(platform: 1 | 2, minimum: string | null = null, url: string | null = null) {
  const at = new Date('2026-12-24T08:00:00Z');
  return {
    id: `row-${platform}`,
    platform,
    minimum_version: minimum,
    update_url: url,
    version: 1,
    created_at: at,
    created_by: null,
    updated_at: at,
    updated_by: null,
  } satisfies AppVersionRow;
}

function build(rows: AppVersionRow[] = [row(1), row(2)]) {
  const transaction = vi.fn<(tenant: unknown, work: (tx: object) => unknown) => unknown>(
    (_tenant, work) => work({}),
  );
  const list = vi.fn<Reader>().mockResolvedValue(rows);
  const lock = vi.fn<Reader>().mockResolvedValue(rows[0]);
  const save = vi.fn<AppVersionRepository['save']>((_tx, platform, values) =>
    Promise.resolve({ ...row(platform), ...values, version: 2 }),
  );
  const describe = vi.fn<Reader>().mockResolvedValue(new Map());
  const record = vi.fn<Reader>().mockResolvedValue(undefined);
  const clock = new FixedClock('2026-12-24T08:00:00Z');
  const service = new AppVersionService(
    { db: {}, transaction } as unknown as DatabaseService,
    { list, lock, save } as unknown as AppVersionRepository,
    { describe } as unknown as PersonDirectory,
    { record } as unknown as AuditService,
    clock,
  );
  return { service, clock, list, lock, save, record };
}

describe('AppVersionService.find (the version gate)', () => {
  it('answers the forced update of the platform asked, and null where none is forced', async () => {
    const { service } = build([row(1, '1.2.0', APK), row(2, null, APK)]);
    await expect(service.find(1)).resolves.toEqual({ minimumVersion: '1.2.0', updateUrl: APK });
    await expect(service.find(2)).resolves.toBeNull();
  });

  it('reads the table once for all calls until the answer is stale', async () => {
    const { service, clock, list } = build();
    await service.find(1);
    clock.advance(GATE_CACHE_MS - 1);
    await service.find(2);
    expect(list).toHaveBeenCalledTimes(1);
    clock.advance(1);
    await service.find(1);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('reads again at once after a change', async () => {
    const { service, list } = build();
    await service.find(1);
    await service.update(superAdmin, 1, { version: 1, minimumVersion: '1.2.0', updateUrl: APK });
    list.mockResolvedValue([row(1, '1.2.0', APK), row(2)]);
    await expect(service.find(1)).resolves.toEqual({ minimumVersion: '1.2.0', updateUrl: APK });
  });
});

describe('AppVersionService.update (PLT-58)', () => {
  it('saves both values and audits what was there before', async () => {
    const { service, save, record } = build();
    const answer = await service.update(superAdmin, 1, {
      version: 1,
      minimumVersion: '1.2.0',
      updateUrl: APK,
    });
    expect(answer).toMatchObject({
      platform: 1,
      minimumVersion: '1.2.0',
      updateUrl: APK,
      version: 2,
    });
    expect(save).toHaveBeenCalledWith({}, 1, { minimum_version: '1.2.0', update_url: APK });
    expect(record).toHaveBeenCalledWith(
      {},
      {
        action: 'app_version.update',
        societyId: null,
        institutionId: null,
        entityType: 'app_versions',
        entityId: 'row-1',
        before: { platform: 1, minimumVersion: null, updateUrl: null },
        after: { platform: 1, minimumVersion: '1.2.0', updateUrl: APK },
      },
    );
  });

  it('writes nothing when both values stay as they are', async () => {
    const { service, save, record } = build([row(1, '1.2.0', APK), row(2)]);
    await service.update(superAdmin, 1, { version: 1, minimumVersion: '1.2.0', updateUrl: APK });
    expect(save).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('refuses a stale screen', async () => {
    const { service, save } = build();
    await expect(
      service.update(superAdmin, 1, { version: 9, minimumVersion: '1.2.0', updateUrl: APK }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(save).not.toHaveBeenCalled();
  });

  it('refuses to force an update with nowhere to get it', async () => {
    const { service, lock } = build();
    await expect(
      service.update(superAdmin, 1, { version: 1, minimumVersion: '1.2.0', updateUrl: null }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      options: { errors: [expect.objectContaining({ field: 'updateUrl', code: 'REQUIRED' })] },
    });
    expect(lock).not.toHaveBeenCalled();
  });

  it('is for Super Admin only, whatever the route allows', async () => {
    const { service } = build();
    const owner = { personId: 'o-1', roleCode: 2 } as unknown as Principal;
    await expect(service.list(owner)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
