import { Kysely, PostgresDialect, sql, type RawBuilder } from 'kysely';
import request from 'supertest';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { OtpService } from '../../src/platform/identity/otp.service.js';
import { TokenService } from '../../src/platform/identity/token.service.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { institutions, personaByKey, societies } from '../../src/seeds/two-worlds.js';
import { readAuditRows } from '../support/audit-rows.js';
import { clearLoginState } from '../support/login-state.js';
import { signInWeb } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;

const owner = personaByKey('SO-A1');
const societyB = societies.find((s) => s.key === 'B')!;
const institutionB = institutions.find((i) => i.key === 'B1')!;

const WEBSITE = { 'X-Requested-With': 'bravynix-console' };
const HOUR = 3600_000;
const setCookieOf = (res: request.Response): string =>
  (res.headers['set-cookie'] as unknown as string[])[0]!;

/** A school user's session in a browser (API design 6.1, 10.2): a cookie, 12 hours, and the school roles. */
describe('AUTH-02 and on: a school user on the web', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;

  const http = () => t.app.getHttpServer();
  const rows = async <T = Record<string, unknown>>(query: RawBuilder<unknown>): Promise<T[]> =>
    (await query.execute(ownerDb)).rows as T[];
  const call = (method: 'get' | 'post' | 'put', path: string, token: string, body: object = {}) =>
    request(http())[method](path).set('Authorization', `Bearer ${token}`).send(body);
  const refresh = (cookie: string, headers: Record<string, string> = WEBSITE) =>
    request(http()).post('/v1/auth/refresh').set(headers).set('Cookie', cookie).send();
  const sessionRow = async (id: string) =>
    (
      await rows<{
        client_type: number;
        created_at: Date;
        idle_expires_at: Date;
        absolute_expires_at: Date | null;
        ended_at: Date | null;
        end_reason: number | null;
      }>(sql`select * from auth_sessions where id = ${id}`)
    )[0]!;

  const ownerAudit = (action: string) =>
    readAuditRows<{ id: string; new_values: Record<string, unknown> }>(
      ownerDb,
      sql`action = ${action} and entity_id = ${owner.id}`,
    );
  /**
   * What `act` added to the owner's audit log. Other files sign the same owner in, some with a clock
   * moved forward, so the latest row by time may be one of theirs.
   */
  const auditedBy = async <T>(action: string, act: () => Promise<T>) => {
    const before = new Set((await ownerAudit(action)).map((row) => row.id));
    const result = await act();
    const added = (await ownerAudit(action)).filter((row) => !before.has(row.id));
    return { result, added: added.map((row) => row.new_values) };
  };

  /** Gives the owner a second context: Institution Admin in Society B. */
  const grantSecondContext = () =>
    sql`insert into role_assignments (user_id, role_code, society_id, institution_id, staff_member_id)
      values (${owner.id}, 3, ${societyB.id}, ${institutionB.id}, gen_random_uuid())`.execute(
      ownerDb,
    );

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
  });

  /** The owner as the seed left them: one Owner role, active and unlocked. */
  const restoreOwner = async () => {
    await clearLoginState(ownerDb);
    await sql`delete from role_assignments where user_id = ${owner.id} and role_code = 3`.execute(
      ownerDb,
    );
    await sql`update role_assignments set revoked_at = null, revoked_by = null, revoke_reason = null
      where user_id = ${owner.id}`.execute(ownerDb);
    await sql`update users set account_status = 1, blocked_at = null, locked_until = null,
      failed_login_count = 0 where id = ${owner.id}`.execute(ownerDb);
  };

  afterAll(async () => {
    await restoreOwner();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    await restoreOwner();
    t = await createTestApp();
  });

  afterEach(async () => {
    await t.app.get(OtpService).flush();
    await t.close();
  });

  it('signs in with the email code alone and keeps the refresh token in a cookie for 12 hours', async () => {
    await request(http()).post('/v1/auth/otp').send({ email: owner.email, clientType: 2 });
    await t.app.get(OtpService).flush();
    const code = t.email.latest(owner.email, 'otp')!.variables!.code as string;
    const { result: res, added: logins } = await auditedBy('auth.login', async () =>
      request(http())
        .post('/v1/auth/otp/verify')
        .send({ email: owner.email, code, clientType: 2 })
        .expect(200),
    );

    expect(res.body).toMatchObject({
      code: 'LOGIN_OK',
      data: {
        userType: 2,
        refreshToken: null,
        session: { activeContext: { roleCode: 2 } },
        contexts: [{ roleCode: 2 }],
      },
    });
    const cookie = setCookieOf(res);
    expect(cookie).toMatch(/^bnx_refresh=rt_/);
    for (const part of [
      'Max-Age=43200',
      'Path=/v1/auth',
      'HttpOnly',
      'Secure',
      'SameSite=Strict',
    ]) {
      expect(cookie).toContain(part);
    }

    const session = await sessionRow(res.body.data.session.id);
    expect(session.client_type).toBe(2);
    expect(session.absolute_expires_at!.getTime()).toBe(t.clock.now().getTime() + 12 * HOUR);
    expect(session.idle_expires_at).toEqual(session.absolute_expires_at);
    const me = await call('get', '/v1/me', res.body.data.accessToken as string).expect(200);
    expect(me.body.data.contexts).toMatchObject([{ roleCode: 2 }]);
    await call('get', '/v1/institutions', res.body.data.accessToken as string).expect(200);
    expect(logins).toEqual([{ channel: 'web' }]);
  });

  it('renews from the cookie, with the website header, and never past 12 hours', async () => {
    const { login, cookie } = await signInWeb(t, owner.email);
    const signedInAt = (await sessionRow(login.session.id)).absolute_expires_at!;

    await refresh(cookie, {}).expect(403);
    // Five minutes before the end, so the new access token outlives the session.
    t.clock.advance(12 * HOUR - 5 * 60_000 - 61_000);
    const renewed = await refresh(cookie).expect(200);
    expect(renewed.body.data).toMatchObject({ refreshToken: null });
    const next = setCookieOf(renewed);
    expect(next).toContain(
      `Max-Age=${String(Math.floor((signedInAt.getTime() - t.clock.now().getTime()) / 1000))}`,
    );
    const token = renewed.body.data.accessToken as string;
    await call('get', '/v1/me', token).expect(200);

    t.clock.advance(5 * 60_000);
    const late = await call('get', '/v1/me', token).expect(401);
    expect(late.body).toMatchObject({ code: 'SESSION_ENDED', data: { reason: 'expired' } });
    const refused = await refresh(next.split(';')[0]!).expect(401);
    expect(refused.body.code).toBe('SESSION_ENDED');
  });

  it('chooses and switches roles, and stays a browser session', async () => {
    await grantSecondContext();
    const { login, cookie } = await signInWeb(t, owner.email);
    expect(login.session.activeContext).toBeNull();

    const switched = await call('post', '/v1/auth/context', login.accessToken, {
      roleCode: 3,
      societyId: societyB.id,
    }).expect(200);
    const token = switched.body.data.accessToken as string;
    const claims = await t.app.get(TokenService).checkAccessToken(token, t.clock.now());
    expect(claims).toMatchObject({ claims: { roleCode: 3, clientType: 'console' } });

    // A role 1 context does not exist for a school session.
    await call('post', '/v1/auth/context', token, { roleCode: 1 }).expect(400);
    // Renewed from the cookie, the session keeps the chosen role.
    const renewed = await refresh(cookie).expect(200);
    const me = await call('get', '/v1/me', renewed.body.data.accessToken as string).expect(200);
    expect(me.body.data.session.activeContext).toMatchObject({ roleCode: 3 });
    // Push alerts stay on phones (ME-04).
    await call('put', '/v1/me/push-device', token, { fcmToken: 'x', platform: 1 }).expect(403);
  });

  it('logs out only with the website header, and takes the cookie with it', async () => {
    const { login, cookie } = await signInWeb(t, owner.email);
    await call('post', '/v1/auth/logout', login.accessToken).expect(403);
    const out = await call('post', '/v1/auth/logout', login.accessToken).set(WEBSITE).expect(200);
    expect(setCookieOf(out)).toContain('Expires=Thu, 01 Jan 1970');
    expect((await sessionRow(login.session.id)).end_reason).toBe(1);
    const after = await refresh(cookie).expect(401);
    expect(after.body.code).toBe('SESSION_ENDED');
  });

  it('answers a renewal repeated within seconds with the same new cookie, two at once too', async () => {
    const { login, cookie } = await signInWeb(t, owner.email);
    const [one, two] = await Promise.all([refresh(cookie), refresh(cookie)]);
    expect([one.status, two.status]).toEqual([200, 200]);
    const next = setCookieOf(one).split(';')[0]!;
    expect(setCookieOf(two).split(';')[0]).toBe(next);
    t.clock.advance(9000);
    expect(setCookieOf(await refresh(cookie).expect(200)).split(';')[0]).toBe(next);
    expect((await sessionRow(login.session.id)).ended_at).toBeNull();
    const stored = await rows(
      sql`select id from refresh_tokens where session_id = ${login.session.id} and used_at is null`,
    );
    expect(stored).toHaveLength(1);

    // The new cookie has been used: the one before it is now an old copy.
    await refresh(next).expect(200);
    const old = await refresh(cookie).expect(401);
    expect(old.body.code).toBe('REFRESH_TOKEN_REUSED');
    expect((await sessionRow(login.session.id)).end_reason).toBe(5);
  });

  it('ends the session of a copied cookie, and records it as the web', async () => {
    const { login, cookie } = await signInWeb(t, owner.email);
    await refresh(cookie).expect(200);
    t.clock.advance(11_000);
    const { result: again, added: reuse } = await auditedBy('auth.token_reuse', async () =>
      refresh(cookie).expect(401),
    );
    expect(again.body.code).toBe('REFRESH_TOKEN_REUSED');
    expect((await sessionRow(login.session.id)).end_reason).toBe(5);
    expect(reuse).toEqual([{ channel: 'web' }]);
  });

  it('ends on a block and on a lost role, as a phone session does', async () => {
    const blocked = await signInWeb(t, owner.email);
    await sql`update users set account_status = 2, blocked_at = now() where id = ${owner.id}`.execute(
      ownerDb,
    );
    const res = await call('get', '/v1/me', blocked.login.accessToken).expect(401);
    expect(res.body).toMatchObject({ code: 'SESSION_ENDED', data: { reason: 'blocked' } });

    await sql`update users set account_status = 1, blocked_at = null where id = ${owner.id}`.execute(
      ownerDb,
    );
    await clearLoginState(ownerDb);
    const revoked = await signInWeb(t, owner.email);
    await sql`update role_assignments set revoked_at = now(), revoked_by = ${owner.id},
      revoke_reason = 'test' where user_id = ${owner.id}`.execute(ownerDb);
    const gone = await refresh(revoked.cookie).expect(401);
    expect(gone.body).toMatchObject({ code: 'SESSION_ENDED', data: { reason: 'admin_revoked' } });
  });
});
