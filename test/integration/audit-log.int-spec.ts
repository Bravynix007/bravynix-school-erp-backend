import { Kysely, PostgresDialect } from 'kysely';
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

interface Entry {
  id: string;
  createdAt: string;
  societyId: string | null;
  institutionId: string | null;
  actor: { userId: string | null; roleCode: number | null; displayName: string | null };
  action: string;
  entityType: string | null;
  entityId: string | null;
  outcome: number;
  newValues: unknown;
}

/** AUD-01 (API design 20.3, PRD 7.16): the audit log of a Society, read by its Owners alone. */
describe('audit log (AUD-01)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let admin: string;

  let societyA: string;
  let first: string;
  let second: string;
  let owner: SignedInPerson;
  let firstAdmin: SignedInPerson;
  let otherOwner: SignedInPerson;
  let teacherToken: string;

  const entries = async (token: string, query = ''): Promise<Entry[]> => {
    const res = await api('get', `/v1/audit-logs${query}`, token);
    expect(res.status).toBe(200);
    return res.body.data as unknown as Entry[];
  };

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
    t.clock.set('2026-12-05T06:00:00.000Z');
    await clearLoginState(ownerDb);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    societyA = await kit.society(admin);
    owner = await fixtures.owner(societyA);
    first = await kit.institution(owner.token, categoryId);
    t.clock.advanceMinutes(5);
    second = await kit.institution(owner.token, categoryId);
    firstAdmin = await fixtures.institutionAdmin(societyA, [first]);
    otherOwner = await fixtures.owner(await kit.society(admin));
    await kit.institution(otherOwner.token, categoryId);
    const teacher = await kit.staff(owner.token, first, categoryId);
    teacherToken = await kit.actingAs(teacher.person.email, 4, societyA);
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  it('shows the Owner the entries of their Society newest first, and none of another', async () => {
    const list = await entries(owner.token);
    expect(list.length).toBeGreaterThanOrEqual(3);
    expect(list.every((entry) => entry.societyId === societyA)).toBe(true);
    const times = list.map((entry) => entry.createdAt);
    expect(times).toEqual(times.toSorted().toReversed());
    const added = list.filter((entry) => entry.action === 'institution.create');
    expect(added.map((entry) => entry.entityId).toSorted()).toEqual([first, second].toSorted());
    expect(added[0]).toMatchObject({
      institutionId: expect.any(String),
      actor: { userId: owner.person, roleCode: 2 },
      entityType: 'institution',
      outcome: 1,
    });
    expect(JSON.stringify(list)).not.toMatch(/ipAddress|userAgent|ip_address|user_agent/);
    const others = await entries(otherOwner.token);
    expect(others.some((entry) => entry.societyId === societyA)).toBe(false);
  });

  it('pages by cursor without repeating or skipping, and refuses a cursor used with other filters', async () => {
    const all = await entries(owner.token, '?limit=100');
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 100; page += 1) {
      const res = await api(
        'get',
        `/v1/audit-logs?limit=2${cursor ? `&cursor=${cursor}` : ''}`,
        owner.token,
      );
      expect(res.status).toBe(200);
      seen.push(...(res.body.data as unknown as Entry[]).map((entry) => entry.id));
      cursor = res.body.meta!.nextCursor as string | null;
      if (!res.body.meta!.hasMore) break;
      expect(res.body.meta!.limit).toBe(2);
    }
    expect(seen).toEqual(all.map((entry) => entry.id));
    const first2 = await api('get', '/v1/audit-logs?limit=1', owner.token);
    const reused = await api(
      'get',
      `/v1/audit-logs?limit=1&action=institution.create&cursor=${first2.body.meta!.nextCursor as string}`,
      owner.token,
    );
    expect(reused.status).toBe(400);
    expect(reused.body.code).toBe('CURSOR_INVALID');
  });

  it('narrows by Institution, person, action, record and days', async () => {
    const byInstitution = await entries(owner.token, `?institutionId=${second}`);
    expect(byInstitution.length).toBeGreaterThan(0);
    expect(byInstitution.every((entry) => entry.institutionId === second)).toBe(true);

    const byAction = await entries(owner.token, '?action=institution.create');
    expect(byAction.map((entry) => entry.action)).toEqual([
      'institution.create',
      'institution.create',
    ]);

    const byPerson = await entries(owner.token, `?actorId=${owner.person}`);
    expect(byPerson.length).toBeGreaterThan(0);
    expect(byPerson.every((entry) => entry.actor.userId === owner.person)).toBe(true);
    expect(await entries(owner.token, `?actorId=${firstAdmin.person}`)).toEqual([]);

    const byRecord = await entries(owner.token, `?entityType=institution&entityId=${first}`);
    expect(byRecord.length).toBeGreaterThan(0);
    expect(byRecord.every((entry) => entry.entityId === first)).toBe(true);

    expect((await entries(owner.token, '?from=2026-12-05&to=2026-12-05')).length).toBeGreaterThan(
      0,
    );
    expect(await entries(owner.token, '?from=2026-12-06')).toEqual([]);
    expect(await entries(owner.token, '?to=2026-12-04')).toEqual([]);
  });

  it('refuses a bad filter, an Institution the caller does not reach, and a day range backwards', async () => {
    const outsider = await api('get', `/v1/audit-logs?institutionId=${second}`, otherOwner.token);
    expect(outsider.status).toBe(404);
    const backwards = await api('get', '/v1/audit-logs?from=2026-12-06&to=2026-12-05', owner.token);
    expect(backwards.status).toBe(400);
    expect(backwards.body.errors).toEqual([expect.objectContaining({ field: 'to' })]);
    for (const query of [
      '?action=Bad',
      '?from=2026-13-01',
      '?actorId=nope',
      '?limit=0',
      '?limit=101',
    ]) {
      const res = await api('get', `/v1/audit-logs${query}`, owner.token);
      expect(res.status).toBe(400);
    }
  });

  it('is for Society Owners alone', async () => {
    for (const token of [firstAdmin.token, teacherToken, admin]) {
      const res = await api('get', '/v1/audit-logs', token);
      expect(res.status).toBe(403);
    }
    const anonymous = await api('get', '/v1/audit-logs', '');
    expect(anonymous.status).toBe(401);
  });

  it('is read under row-level security: an Owner’s session sees no row of another Society even by id', async () => {
    const list = await entries(otherOwner.token);
    const mine = list[0]!;
    const ownerView = await database.transaction(
      { societyId: societyA, roleCode: 2, personId: owner.person, institutionIds: [first, second] },
      (tx) => tx.selectFrom('audit_logs').select('id').where('id', '=', mine.id).execute(),
    );
    expect(ownerView).toEqual([]);
  });
});
