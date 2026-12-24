import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { readAuditRows } from '../support/audit-rows.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures } from '../support/platform-fixtures.js';
import { createScratchSociety, removeScratchSocieties } from '../support/scratch-society.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');

const ANDROID = 1;
const IOS = 2;
const APK = 'https://downloads.example/bravynix-erp.apk';

const linkOf = (length: number) => 'https://downloads.example/'.padEnd(length, 'a');

interface Version {
  platform: 1 | 2;
  minimumVersion: string | null;
  updateUrl: string | null;
  version: number;
  updatedBy: { id: string | null; displayName: string };
}

/** PLT-57, PLT-58 and the version gate (API design 5.2, 10.4l): Super Admin makes old apps update. */
describe('forced app update', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let api: ReturnType<typeof apiCaller>;
  let fixtures: PlatformFixtures;
  let admin: string;
  const societyId = randomUUID();

  const list = async (token = admin) => {
    const res = await api('get', '/v1/platform/app-versions', token);
    return { status: res.status, rows: res.body.data as unknown as Version[] };
  };
  const rowOf = async (platform: 1 | 2) =>
    (await list()).rows.find((r) => r.platform === platform)!;
  const set = async (
    platform: 1 | 2 | 3,
    minimumVersion: string | null,
    updateUrl: string | null,
    version?: number,
  ) =>
    api('put', `/v1/platform/app-versions/${platform}`, admin, {
      version: version ?? (platform === 3 ? 1 : (await rowOf(platform)).version),
      minimumVersion,
      updateUrl,
    });
  /** A call as a phone makes it, before anyone is signed in. */
  const phone = (version: string, platform = 'android') =>
    request(t.app.getHttpServer())
      .post('/v1/auth/otp')
      .set('X-App-Platform', platform)
      .set('X-App-Version', version)
      .send({});
  /**
   * Sends two saves made from the same screen while the table is locked against writers, and lets them go once
   * both are waiting. A plain read passes the lock, so only the row lock makes the second see what the first did.
   */
  const savedTogether = async (platform: 1 | 2, minimums: [string, string]) => {
    const { version } = await rowOf(platform);
    let saves: Promise<{ status: number }[]> | undefined;
    await ownerDb.transaction().execute(async (tx) => {
      await sql`lock table app_versions in exclusive mode`.execute(tx);
      saves = Promise.all(minimums.map((minimum) => set(platform, minimum, APK, version)));
      for (let tries = 0; tries < 100; tries += 1) {
        const { rows } = await sql<{ waiting: number }>`
          select count(*)::int as waiting from pg_locks where not granted`.execute(ownerDb);
        if (rows[0]!.waiting === 2) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('the two saves never waited on the lock');
    });
    return (await saves!).map((res) => res.status).toSorted();
  };
  const liftAll = async () => {
    for (const row of (await list()).rows) {
      if (row.minimumVersion !== null) await set(row.platform, null, row.updateUrl);
    }
  };

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    t = await createTestApp();
    api = apiCaller(t);
    fixtures = new PlatformFixtures(t, ownerDb);
    await createScratchSociety(ownerDb, societyId);
  });

  beforeEach(async () => {
    await clearLoginState(ownerDb);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
  });

  afterAll(async () => {
    // Every other file shares this database, and its phones must not be told to update.
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
    await liftAll();
    await clearLoginState(ownerDb);
    await removeScratchSocieties(ownerDb, [societyId]);
    await fixtures.cleanup();
    await t.close();
    await ownerDb.destroy();
  });

  it('starts with no update forced on either platform', async () => {
    await liftAll();
    const { status, rows } = await list();
    expect(status).toBe(200);
    expect(rows.map((row) => [row.platform, row.minimumVersion])).toEqual([
      [ANDROID, null],
      [IOS, null],
    ]);
    expect((await phone('0.0.1')).status).toBe(400);
  });

  it('stops older apps of that platform at once, with the link, and lets them in again when lifted', async () => {
    const forced = await set(ANDROID, '1.2.0', APK);
    expect(forced.status).toBe(200);
    expect(forced.body.data).toMatchObject({
      platform: ANDROID,
      minimumVersion: '1.2.0',
      updateUrl: APK,
      updatedBy: { id: superAdmin.id },
    });

    const old = await phone('1.1.9+40');
    expect(old.status).toBe(426);
    expect(old.body).toMatchObject({
      code: 'APP_UPDATE_REQUIRED',
      data: { storeUrl: APK, minimumVersion: '1.2.0' },
    });
    // Current builds, iPhones and the console (no app headers) go on: the empty body is what refuses them.
    expect((await phone('1.2.0+41')).status).toBe(400);
    expect((await phone('1.1.9', 'ios')).status).toBe(400);
    expect((await list()).status).toBe(200);

    expect((await set(ANDROID, null, APK)).status).toBe(200);
    expect((await phone('1.1.9')).status).toBe(400);

    const audit = await readAuditRows(ownerDb, sql`action = 'app_version.update'`);
    // Only what changed is kept.
    expect(audit.at(-1)).toMatchObject({
      society_id: null,
      old_values: { minimumVersion: '1.2.0' },
      new_values: { minimumVersion: null },
    });
  });

  it('refuses a stale screen, a half-filled form, a link that is not https and an unknown platform', async () => {
    const row = await rowOf(IOS);
    expect((await set(IOS, '2.0.0', APK, row.version + 1)).body.code).toBe('VERSION_CONFLICT');
    expect((await set(IOS, '2.0.0', null)).body.errors).toMatchObject([
      { field: 'updateUrl', code: 'REQUIRED' },
    ]);
    expect((await set(IOS, '2.0', APK)).body.errors).toMatchObject([
      { field: 'minimumVersion', code: 'INVALID_FORMAT' },
    ]);
    expect((await set(IOS, '2.0.0', 'http://downloads.example/a.apk')).body.errors).toMatchObject([
      { field: 'updateUrl', code: 'INVALID_FORMAT' },
    ]);
    const missing = await api('put', '/v1/platform/app-versions/2', admin, {
      version: row.version,
    });
    expect(missing.status).toBe(400);
    expect((await set(3, '2.0.0', APK)).status).toBe(404);
    expect(await rowOf(IOS)).toMatchObject({ minimumVersion: null, version: row.version });
  });

  it('takes one of two saves made from the same screen', async () => {
    const { version } = await rowOf(IOS);
    expect((await set(IOS, '2.0.0', APK, version)).body.data).toMatchObject({
      version: version + 1,
    });
    expect((await set(IOS, '2.1.0', APK, version)).body.code).toBe('VERSION_CONFLICT');

    expect(await savedTogether(IOS, ['3.0.0', '3.1.0'])).toEqual([200, 409]);
    await liftAll();
  });

  it('takes a link of up to 500 characters', async () => {
    expect((await set(IOS, null, linkOf(501))).body.errors).toMatchObject([
      { field: 'updateUrl', code: 'TOO_LONG' },
    ]);
    expect((await set(IOS, null, linkOf(500))).status).toBe(200);
  });

  it('is for Super Admin only, in the API and in the database', async () => {
    const owner = await fixtures.owner(societyId);
    expect((await list(owner.token)).status).toBe(403);
    const attempt = await api('put', '/v1/platform/app-versions/1', owner.token, {
      version: 1,
      minimumVersion: '9.0.0',
      updateUrl: APK,
    });
    expect(attempt.status).toBe(403);

    const appDb = new Kysely<unknown>({
      dialect: new PostgresDialect({
        pool: createPool(process.env.TEST_DATABASE_URL!, 1, 30_000),
      }),
    });
    try {
      // With no Super Admin in the transaction, the rows can be read and not changed.
      const changed = await sql`update app_versions set minimum_version = '9.0.0'`.execute(appDb);
      expect(changed.numAffectedRows).toBe(0n);
      await expect(sql`delete from app_versions`.execute(appDb)).rejects.toThrow(
        /permission denied/,
      );
      const read = await sql`select platform from app_versions`.execute(appDb);
      expect(read.rows).toHaveLength(2);
    } finally {
      await appDb.destroy();
    }
  });
});
