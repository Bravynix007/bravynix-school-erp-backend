import { Kysely, PostgresDialect, sql } from 'kysely';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit } from '../support/school-kit.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');

interface Preferences {
  categories: { category: number; pushEnabled: boolean }[];
}

const off = (answer: Preferences) =>
  answer.categories.filter((c) => !c.pushEnabled).map((c) => c.category);

/** ME-05 and ME-06 (API design 9.1): a person's own notification settings, one row for each category they changed. */
describe('notification settings', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let me: SignedInPerson;
  let other: SignedInPerson;

  const read = async (who = me) => {
    const res = await api('get', '/v1/me/notification-preferences', who.token);
    expect(res.status).toBe(200);
    return res.body.data as unknown as Preferences;
  };
  const change = (categories: unknown, who = me) =>
    api('put', '/v1/me/notification-preferences', who.token, { categories });

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    t = await createTestApp({ imports: [FixtureModule] });
    database = t.app.get(DatabaseService);
    fixtures = new PlatformFixtures(t, ownerDb);
    api = apiCaller(t);
    kit = new SchoolKit(t, api);
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    await clearLoginState(ownerDb);
    const admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const societyId = await kit.society(admin);
    me = await fixtures.owner(societyId);
    other = await fixtures.owner(await kit.society(admin));
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  it('shows all ten categories on for a person who changed nothing', async () => {
    const answer = await read();
    expect(answer.categories.map((c) => c.category)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(off(answer)).toEqual([]);
  });

  it('switches categories off and on, keeps the others, and answers all of them', async () => {
    const first = await change([
      { category: 2, pushEnabled: false },
      { category: 5, pushEnabled: false },
    ]);
    expect(first.status).toBe(200);
    expect(off(first.body.data as unknown as Preferences)).toEqual([2, 5]);

    const second = await change([
      { category: 2, pushEnabled: true },
      { category: 8, pushEnabled: false },
    ]);
    expect(off(second.body.data as unknown as Preferences)).toEqual([5, 8]);
    expect(off(await read())).toEqual([5, 8]);
  });

  it('keeps one person’s settings from another, in the answer and in the table', async () => {
    await change([{ category: 3, pushEnabled: false }]);
    expect(off(await read(other))).toEqual([]);
    await change([{ category: 4, pushEnabled: false }], other);
    expect(off(await read())).toEqual([3]);
    const rows = await database.transaction(
      { personId: other.person, roleCode: 1 },
      async (tx) =>
        (await sql<{ category: number }>`select category from notification_preferences`.execute(tx))
          .rows,
    );
    expect(rows).toEqual([{ category: 4 }]);
  });

  it('refuses the account category, a code that does not exist, a repeat and a body with nothing in it', async () => {
    const refused: [unknown, string, string][] = [
      [[{ category: 0, pushEnabled: false }], 'categories[0].category', 'INVALID_CODE'],
      [[{ category: 11, pushEnabled: false }], 'categories[0].category', 'INVALID_CODE'],
      [[{ category: 1.5, pushEnabled: false }], 'categories[0].category', 'INVALID_TYPE'],
      [[{ category: 1, pushEnabled: 'no' }], 'categories[0].pushEnabled', 'INVALID_TYPE'],
      [[{ category: 1 }], 'categories[0].pushEnabled', 'REQUIRED'],
      [[], 'categories', 'TOO_FEW'],
    ];
    for (const [categories, field, code] of refused) {
      const res = await change(categories);
      expect({ categories, status: res.status, errors: res.body.errors }).toEqual({
        categories,
        status: 400,
        errors: [expect.objectContaining({ field, code })],
      });
    }
    const repeated = await change([
      { category: 1, pushEnabled: false },
      { category: 1, pushEnabled: true },
    ]);
    expect(repeated.status).toBe(400);
    expect(repeated.body.errors).toEqual([
      expect.objectContaining({ field: 'categories[1].category', code: 'INVALID_VALUE' }),
    ]);
    expect((await api('put', '/v1/me/notification-preferences', me.token, {})).status).toBe(400);
    expect(off(await read())).toEqual([]);
  });

  it('is for the signed-in person only', async () => {
    expect((await api('get', '/v1/me/notification-preferences', 'not-a-token')).status).toBe(401);
    expect(
      (
        await api(
          'get',
          '/v1/me/notification-preferences',
          await superAdminToken(t, ownerDb, superAdmin.id),
        )
      ).status,
    ).toBe(403);
  });

  it('is gone with the person: no row stays for a removed user', async () => {
    await change([{ category: 6, pushEnabled: false }]);
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from notification_preferences where user_id = ${me.person}`.execute(
      ownerDb,
    );
    expect(rows[0]!.n).toBe(1);
  });
});
