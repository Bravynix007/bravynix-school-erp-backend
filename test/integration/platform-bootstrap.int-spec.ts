import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { buildOpenApiDocument } from '../../src/bootstrap/openapi.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { BackgroundMailer } from '../../src/platform/identity/background-mailer.js';
import { OTP_LIMITS } from '../../src/platform/identity/otp-limits.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { readAuditRows } from '../support/audit-rows.js';
import { clearLoginState } from '../support/login-state.js';
import { removeScratchPeople, scratchEmail } from '../support/scratch-people.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const TOKEN = 'bootstrap-token-for-tests-only-0123456789abcdef';
const PATH = '/v1/platform/super-admins/bootstrap';

describe('PLT-49 first Super Admin', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  const emails: string[] = [];
  /** The seeded Super Admin grants set aside for a test of an empty platform, put back after it. */
  let setAside: string[] = [];

  const person = () => {
    const email = scratchEmail();
    emails.push(email);
    return { email, firstName: 'Venkatesh', lastName: 'Prasad' };
  };
  const call = (body: object, token: string | null = TOKEN) => {
    const req = request(t.app.getHttpServer()).post(PATH);
    return (token === null ? req : req.set('X-Bootstrap-Token', token)).send(body);
  };
  const superAdmins = async () =>
    (
      await sql<{
        n: number;
      }>`select count(*) as n from role_assignments where role_code = 1 and revoked_at is null`.execute(
        ownerDb,
      )
    ).rows[0]!.n;
  const userCount = async (email: string) =>
    (
      await sql<{ n: number }>`select count(*) as n from users where email = ${email}`.execute(
        ownerDb,
      )
    ).rows[0]!.n;

  /** An empty platform: every active Super Admin grant is revoked for the test, with its ID kept to restore. */
  const emptyPlatform = async () => {
    setAside = (
      await sql<{ id: string }>`
        update role_assignments set revoked_at = now(), revoke_reason = 'bootstrap test'
        where role_code = 1 and revoked_at is null returning id`.execute(ownerDb)
    ).rows.map((row) => row.id);
  };

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    process.env.BOOTSTRAP_TOKEN = TOKEN;
    t = await createTestApp();
  });

  afterAll(async () => {
    delete process.env.BOOTSTRAP_TOKEN;
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    await clearLoginState(ownerDb);
  });

  afterEach(async () => {
    await removeScratchPeople(ownerDb, emails.splice(0));
    if (setAside.length > 0) {
      await sql`update role_assignments set revoked_at = null, revoke_reason = null
        where id in (${sql.join(setAside)})`.execute(ownerDb);
      setAside = [];
    }
    await clearLoginState(ownerDb);
  });

  it('is closed with 409 BOOTSTRAP_CLOSED while a Super Admin exists, and makes nobody', async () => {
    const body = person();
    const before = await superAdmins();
    const res = await call(body);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('BOOTSTRAP_CLOSED');
    expect(await superAdmins()).toBe(before);
    expect(await userCount(body.email)).toBe(0);
  });

  it('refuses a missing or wrong token with 403 and makes nobody', async () => {
    await emptyPlatform();
    const body = person();
    for (const token of [null, '', 'wrong', `${TOKEN}x`, TOKEN.slice(1)]) {
      const res = await call(body, token);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
    }
    expect(await superAdmins()).toBe(0);
    expect(await userCount(body.email)).toBe(0);
  });

  it('makes the first Super Admin: seat 1, Pending, named, welcomed, audited, and not again', async () => {
    await emptyPlatform();
    const body = person();
    const res = await call(body);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      email: body.email,
      displayName: 'Venkatesh Prasad',
      authenticatorSetUp: false,
    });
    const id = res.body.data.id;

    const user = (
      await sql<{
        first_name: string;
        last_name: string;
        account_status: number;
        created_by: string | null;
      }>`
        select first_name, last_name, account_status, created_by from users where id = ${id}`.execute(
        ownerDb,
      )
    ).rows[0]!;
    expect(user).toEqual({
      first_name: 'Venkatesh',
      last_name: 'Prasad',
      account_status: 3,
      created_by: null,
    });
    const grant = (
      await sql<{ seat_no: number; created_by: string | null }>`
        select seat_no, created_by from role_assignments
        where user_id = ${id} and role_code = 1 and revoked_at is null`.execute(ownerDb)
    ).rows;
    expect(grant).toEqual([{ seat_no: 1, created_by: null }]);

    await t.app.get(BackgroundMailer).flush();
    expect(t.email.latest(body.email, 'welcome')!.text).toContain('as a Super Admin on');

    const [entry, ...rest] = await readAuditRows<{
      actor_user_id: string | null;
      society_id: string | null;
      new_values: Record<string, unknown> | null;
    }>(ownerDb, sql`action = 'super_admin.bootstrap' and entity_id = ${id}`);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ actor_user_id: null, society_id: null });
    expect(JSON.stringify(entry!.new_values)).not.toContain(body.email);

    const again = await call(person());
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('BOOTSTRAP_CLOSED');
    expect(await superAdmins()).toBe(1);
  });

  it('lets exactly one of two calls at once make the first Super Admin', async () => {
    await emptyPlatform();
    let pending: Promise<{ status: number }[]> | undefined;
    // Two requests in one process do not overlap by themselves, so the test holds the seat lock until both wait on it.
    await ownerDb.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended('grants:1:platform', 0))`.execute(
        trx,
      );
      pending = Promise.all([call(person()), call(person())]);
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    const results = await pending!;
    expect(results.map((res) => res.status).toSorted()).toEqual([201, 409]);
    expect(await superAdmins()).toBe(1);
  });

  it('checks the token before it looks at the body', async () => {
    await emptyPlatform();
    for (const token of [null, 'wrong']) {
      const res = await call({}, token);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
      expect(res.body.errors).toBeFalsy();
    }
  });

  it('counts every call while open: wrong tokens get 403 up to the per-IP limit, then 429', async () => {
    await emptyPlatform();
    for (let attempt = 0; attempt < OTP_LIMITS.ipRequestsPerMinute; attempt += 1) {
      expect((await call({}, 'wrong')).status).toBe(403);
    }
    // The right token is held back too: the limit is on the address, not on the guess.
    for (const token of ['wrong', TOKEN]) {
      const res = await call(person(), token);
      expect(res.status).toBe(429);
      expect(res.body.code).toBe('RATE_LIMITED');
    }
    expect(await superAdmins()).toBe(0);
  });

  it('asks for both names and a valid email', async () => {
    await emptyPlatform();
    for (const body of [
      { email: scratchEmail(), firstName: 'Venkatesh' },
      { email: scratchEmail(), lastName: 'Prasad' },
      { email: 'not-an-email', firstName: 'Venkatesh', lastName: 'Prasad' },
      {},
    ]) {
      expect((await call(body)).status).toBe(400);
    }
    expect(await superAdmins()).toBe(0);
  });

  it('refuses the email of a Society Owner with 409 ROLE_CONFLICT', async () => {
    await emptyPlatform();
    const owner = (
      await sql<{ email: string }>`
        select u.email from users u join role_assignments r on r.user_id = u.id
        where r.role_code = 2 and r.revoked_at is null limit 1`.execute(ownerDb)
    ).rows[0]!;
    const res = await call({ email: owner.email, firstName: 'Venkatesh', lastName: 'Prasad' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ROLE_CONFLICT');
    expect(await superAdmins()).toBe(0);
  });

  it('is not in the published OpenAPI document', async () => {
    const document = buildOpenApiDocument(t.app);
    expect(Object.keys(document.paths)).not.toContain('/v1/platform/super-admins/bootstrap');
    expect(Object.keys(document.paths)).toContain('/v1/platform/super-admins');
  });
});

describe('PLT-49 with no token configured', () => {
  let t: TestApp;
  let ownerDb: Kysely<unknown>;

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    delete process.env.BOOTSTRAP_TOKEN;
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    await clearLoginState(ownerDb);
  });

  it('answers 404 NOT_FOUND whatever is sent, as a route that does not exist', async () => {
    const valid = { email: scratchEmail(), firstName: 'Venkatesh', lastName: 'Prasad' };
    for (const token of [null, TOKEN]) {
      for (const body of [valid, {}]) {
        const req = request(t.app.getHttpServer()).post(PATH);
        const res = await (token === null ? req : req.set('X-Bootstrap-Token', token)).send(body);
        expect(res.status).toBe(404);
        expect(res.body.code).toBe('NOT_FOUND');
        expect(res.body.errors).toBeFalsy();
      }
    }
  });

  it('counts nothing toward the per-IP limit, so a flood is not told from one on an unknown path', async () => {
    const statuses = new Set<number>();
    for (let attempt = 0; attempt < 25; attempt += 1) {
      statuses.add((await request(t.app.getHttpServer()).post(PATH).send({})).status);
    }
    expect([...statuses]).toEqual([404]);
  });
});
