import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { newId } from '../../src/common/ids/ids.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { BackgroundMailer } from '../../src/platform/identity/index.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { clearBlocks, setBlock } from '../support/blocks.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { removeScratchSocieties } from '../support/scratch-society.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');

/** 23 December 2026 in IST. */
const TEST_DAY = '2026-12-23T04:30:00.000Z';

const ratesPath = '/v1/platform-price-rates';

interface OwnerRate {
  ratePerStudentAmount: string;
  effectiveFromDate: string;
}

interface InstitutionRates {
  institution: { id: string; name: string };
  rateInForce: OwnerRate | null;
  upcomingRates: OwnerRate[];
}

const dataOf = (res: { body: { data: unknown } }) => res.body.data as InstitutionRates[];

describe('BIL-03 the Owner’s view of the rate per student (PRD 3.2, 9.2)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let fixtures: PlatformFixtures;
  let admin: string;
  let api: ReturnType<typeof apiCaller>;
  const societies: string[] = [];

  /** A Society with an Owner. */
  const society = async (): Promise<{ societyId: string; owner: SignedInPerson }> => {
    const res = await api('post', '/v1/platform/societies', admin, {
      name: 'Sunrise Trust',
      code: `S${newId().slice(-12)}`,
    });
    expect(res.status).toBe(201);
    societies.push(res.body.data.id);
    return { societyId: res.body.data.id, owner: await fixtures.owner(res.body.data.id) };
  };

  const institution = async (owner: SignedInPerson, name: string) => {
    const res = await api('post', '/v1/institutions', owner.token, {
      name,
      code: `I${newId().slice(-10)}`,
      address: { line1: '12 Lake Road' },
    });
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  };

  const setRate = async (institutionId: string, amount: string, from: string) => {
    const res = await api('post', `/v1/platform/institutions/${institutionId}/price-rates`, admin, {
      ratePerStudentAmount: amount,
      effectiveFromDate: from,
      note: 'Internal note for BravyNix only',
    });
    expect(res.status).toBe(201);
  };

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    t = await createTestApp({ imports: [FixtureModule] });
    fixtures = new PlatformFixtures(t, ownerDb);
    api = apiCaller(t);
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    await clearLoginState(ownerDb);
    t.clock.set(TEST_DAY);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
    await sql`update auth_sessions set idle_expires_at = '2040-01-01', absolute_expires_at = '2040-01-01'
      where user_id = ${superAdmin.id}`.execute(ownerDb);
  });

  afterEach(async () => {
    await t.app.get(BackgroundMailer).flush();
    await clearBlocks(ownerDb);
    await clearLoginState(ownerDb);
    await removeScratchSocieties(ownerDb, societies.splice(0));
    await fixtures.cleanup();
  });

  it('keeps the rates from Super Admin and Institution Admins, and from callers with no token', async () => {
    const { societyId, owner } = await society();
    const institutionId = await institution(owner, 'Green Valley School');
    const adminOf = await fixtures.institutionAdmin(societyId, [institutionId]);
    for (const token of [admin, adminOf.token]) {
      const res = await api('get', ratesPath, token);
      expect([res.status, res.body.code]).toEqual([403, 'FORBIDDEN']);
    }
    expect((await request(t.app.getHttpServer()).get(ratesPath)).status).toBe(401);
    expect((await api('post', ratesPath, owner.token, {})).status).toBe(404);
  });

  it('gives each active Institution, by name, the rate in force and the scheduled ones, without the note', async () => {
    const { owner } = await society();
    const green = await institution(owner, 'Green Valley School');
    const blue = await institution(owner, 'Blue Hills School');
    const red = await institution(owner, 'Red Rock School');
    await setRate(green, '40.00', '2026-04-01');
    await setRate(green, '50.00', '2026-12-23');
    await setRate(green, '60.00', '2027-06-01');
    await setRate(blue, '100.00', '2027-03-23');

    const res = await api('get', ratesPath, owner.token);
    expect(res.status).toBe(200);
    expect(res.body.meta).toBeNull();
    expect(dataOf(res)).toEqual([
      {
        institution: { id: blue, name: 'Blue Hills School' },
        rateInForce: null,
        upcomingRates: [{ ratePerStudentAmount: '100.00', effectiveFromDate: '2027-03-23' }],
      },
      {
        institution: { id: green, name: 'Green Valley School' },
        rateInForce: { ratePerStudentAmount: '50.00', effectiveFromDate: '2026-12-23' },
        upcomingRates: [{ ratePerStudentAmount: '60.00', effectiveFromDate: '2027-06-01' }],
      },
      { institution: { id: red, name: 'Red Rock School' }, rateInForce: null, upcomingRates: [] },
    ]);
    expect(JSON.stringify(res.body)).not.toContain('Internal note');
  });

  it('shows an Owner their own Society’s rates only, and leaves out a deactivated Institution', async () => {
    const one = await society();
    const two = await society();
    const mine = await institution(one.owner, 'Green Valley School');
    const closed = await institution(one.owner, 'Old Campus');
    const theirs = await institution(two.owner, 'Lotus School');
    await setRate(mine, '50.00', '2026-04-01');
    await setRate(closed, '30.00', '2026-04-01');
    await setRate(theirs, '75.00', '2026-04-01');
    expect((await api('delete', `/v1/institutions/${closed}`, one.owner.token)).status).toBe(200);

    const first = dataOf(await api('get', ratesPath, one.owner.token));
    expect(first.map((item) => item.institution.id)).toEqual([mine]);
    const second = dataOf(await api('get', ratesPath, two.owner.token));
    expect(second).toEqual([
      {
        institution: { id: theirs, name: 'Lotus School' },
        rateInForce: { ratePerStudentAmount: '75.00', effectiveFromDate: '2026-04-01' },
        upcomingRates: [],
      },
    ]);
  });

  it('works while the Society’s Owners are blocked, when other Owner calls are refused with 423', async () => {
    const { societyId, owner } = await society();
    const institutionId = await institution(owner, 'Green Valley School');
    await setRate(institutionId, '50.00', '2026-04-01');
    await setBlock(ownerDb, societyId, null, 1, true);

    const refused = await api('get', '/v1/institutions', owner.token);
    expect([refused.status, refused.body.code]).toEqual([423, 'SECTION_BLOCKED']);
    const res = await api('get', ratesPath, owner.token);
    expect(res.status).toBe(200);
    expect(dataOf(res).map((item) => item.institution.id)).toEqual([institutionId]);
  });
});
