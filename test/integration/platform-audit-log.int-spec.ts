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

/** PLT-37 (API design 9.2, PRD 7.16): the audit search of the Super Admin, over every Society. */
describe('platform audit search (PLT-37)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let admin: string;

  let societyA: string;
  let societyB: string;
  let first: string;
  let owner: SignedInPerson;
  let otherOwner: SignedInPerson;
  let firstAdmin: SignedInPerson;
  let teacherToken: string;

  const search = async (query = '', token = admin): Promise<Entry[]> => {
    const res = await api('get', `/v1/platform/audit-logs${query}`, token);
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
    societyB = await kit.society(admin);
    otherOwner = await fixtures.owner(societyB);
    await kit.institution(otherOwner.token, categoryId);
    firstAdmin = await fixtures.institutionAdmin(societyA, [first]);
    const teacher = await kit.staff(owner.token, first, categoryId);
    teacherToken = await kit.actingAs(teacher.person.email, 4, societyA);
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  it('shows the Super Admin the entries of every Society and the platform’s own, newest first', async () => {
    // Earlier specs leave rows that can be newer than these, so each kind of entry is asked for by what it names.
    expect((await search(`?societyId=${societyA}&limit=100`)).length).toBeGreaterThan(0);
    expect((await search(`?societyId=${societyB}&limit=100`)).length).toBeGreaterThan(0);
    const platformOwn = await search(
      '?action=auth.context_switch&from=2026-12-05&to=2026-12-05&limit=100',
    );
    expect(platformOwn.some((entry) => entry.societyId === null)).toBe(true);
    const list = await search('?limit=100');
    const times = list.map((entry) => entry.createdAt);
    expect(times).toEqual(times.toSorted().toReversed());
    expect(JSON.stringify(list)).not.toMatch(/ipAddress|userAgent|ip_address|user_agent/);
  });

  it('narrows by Society, Institution, person, role, action, record and days', async () => {
    const bySociety = await search(`?societyId=${societyA}&limit=100`);
    expect(bySociety.length).toBeGreaterThan(0);
    expect(bySociety.every((entry) => entry.societyId === societyA)).toBe(true);

    const byInstitution = await search(`?institutionId=${first}`);
    expect(byInstitution.length).toBeGreaterThan(0);
    expect(byInstitution.every((entry) => entry.institutionId === first)).toBe(true);

    const bySuperAdmin = await search('?actorRoleCode=1&limit=100');
    expect(bySuperAdmin.length).toBeGreaterThan(0);
    expect(bySuperAdmin.every((entry) => entry.actor.roleCode === 1)).toBe(true);
    const byOwnerRole = await search(`?actorRoleCode=2&societyId=${societyA}&limit=100`);
    expect(byOwnerRole.length).toBeGreaterThan(0);
    expect(byOwnerRole.every((entry) => entry.actor.userId === owner.person)).toBe(true);

    const byPerson = await search(`?actorId=${owner.person}&limit=100`);
    expect(byPerson.every((entry) => entry.actor.userId === owner.person)).toBe(true);

    // Rows of earlier specs stay in the table, so what is counted is bound to the two Societies this one made.
    for (const society of [societyA, societyB]) {
      const byAction = await search(`?societyId=${society}&action=institution.create&limit=100`);
      expect(byAction.length).toBeGreaterThanOrEqual(1);
      expect(byAction.every((entry) => entry.action === 'institution.create')).toBe(true);
    }

    const byRecord = await search(`?entityType=institution&entityId=${first}`);
    expect(byRecord.length).toBeGreaterThan(0);
    expect(byRecord.every((entry) => entry.entityId === first)).toBe(true);

    expect((await search('?from=2026-12-05&to=2026-12-05')).length).toBeGreaterThan(0);
    // Everything this Society did was done on 2026-12-05, so the days around it are empty for it alone.
    expect(await search(`?societyId=${societyA}&from=2026-12-06`)).toEqual([]);
    expect(await search(`?societyId=${societyA}&to=2026-12-04`)).toEqual([]);
    expect(
      (await search(`?societyId=${societyA}&from=2026-12-05&to=2026-12-05`)).length,
    ).toBeGreaterThan(0);
    expect(await search(`?societyId=${'00000000-0000-7000-8000-00000000ffff'}`)).toEqual([]);
  });

  it('pages by cursor without repeating or skipping, and refuses a cursor used with other filters', async () => {
    // The walk is inside one Society's entries, compared with that filter's full list: the table also holds every
    // earlier spec's rows, which a walk over all of it would have to count.
    const filter = `societyId=${societyA}`;
    const all = await search(`?${filter}&limit=100`);
    expect(all.length).toBeGreaterThan(2);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    for (; pages < 100; pages += 1) {
      const res = await api(
        'get',
        `/v1/platform/audit-logs?${filter}&limit=1${cursor ? `&cursor=${cursor}` : ''}`,
        admin,
      );
      expect(res.status).toBe(200);
      seen.push(...(res.body.data as unknown as Entry[]).map((entry) => entry.id));
      cursor = res.body.meta!.nextCursor as string | null;
      if (!res.body.meta!.hasMore) break;
    }
    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(all.map((entry) => entry.id));
    const firstPage = await api('get', `/v1/platform/audit-logs?${filter}&limit=1`, admin);
    const cursorOf = firstPage.body.meta!.nextCursor as string;
    for (const other of [`${filter}&actorRoleCode=1`, `societyId=${societyB}`]) {
      const reused = await api(
        'get',
        `/v1/platform/audit-logs?${other}&limit=1&cursor=${cursorOf}`,
        admin,
      );
      expect(reused.status).toBe(400);
      expect(reused.body.code).toBe('CURSOR_INVALID');
    }
  });

  it('refuses a bad filter and a day range backwards', async () => {
    const backwards = await api(
      'get',
      '/v1/platform/audit-logs?from=2026-12-06&to=2026-12-05',
      admin,
    );
    expect(backwards.status).toBe(400);
    expect(backwards.body.errors).toEqual([expect.objectContaining({ field: 'to' })]);
    for (const query of [
      '?action=Bad',
      '?societyId=nope',
      '?actorRoleCode=9',
      '?actorRoleCode=0',
      '?limit=0',
    ]) {
      expect((await api('get', `/v1/platform/audit-logs${query}`, admin)).status).toBe(400);
    }
  });

  it('is for the Super Admin alone', async () => {
    for (const token of [owner.token, firstAdmin.token, teacherToken]) {
      expect((await api('get', '/v1/platform/audit-logs', token)).status).toBe(403);
    }
    expect((await api('get', '/v1/platform/audit-logs', '')).status).toBe(401);
  });

  it('gives an Owner no more: the entries without a Society stay unreadable to them, in the API and in the database', async () => {
    const own = (await api('get', '/v1/audit-logs?limit=100', owner.token)).body
      .data as unknown as Entry[];
    expect(own.every((entry) => entry.societyId === societyA)).toBe(true);
    const seen = await database.transaction(
      { societyId: societyA, roleCode: 2, personId: owner.person, institutionIds: [first] },
      (tx) => tx.selectFrom('audit_logs').select('society_id').distinct().execute(),
    );
    expect(seen.map((row) => row.society_id)).toEqual([societyA]);
  });
});
