import { RequestContext } from '../../common/request-context/request-context.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../audit/index.js';
import type { DatabaseService } from '../database/index.js';
import { AccountStatus } from './auth-codes.js';
import type { PublicCallLimiter } from './public-call-limiter.js';
import { SessionService } from './session.service.js';
import type { LockedRefreshToken, SessionRepository, SessionRow } from './session.repository.js';
import { TokenService } from './token.service.js';

/** Rules of AUTH-05, AUTH-07 and AUTH-08 with the database replaced; the SQL is covered by the integration tests. */
const SECRET = 'a'.repeat(32);
const tokens = new TokenService(undefined, 'k1', SECRET);
const PRESENTED = 'rt_presented';

const session = (patch: Partial<SessionRow> = {}): SessionRow => ({
  id: 'session-1',
  userId: 'user-1',
  clientType: 1,
  activeRoleCode: 2,
  activeSocietyId: 'soc-1',
  lastUsedAt: new Date('2026-10-26T00:00:00Z'),
  idleExpiresAt: new Date('2026-12-01T00:00:00Z'),
  absoluteExpiresAt: null,
  endedAt: null,
  endReason: null,
  accountStatus: AccountStatus.Active as number,
  displayName: null,
  ...patch,
});

function build(
  options: {
    found?: Partial<Omit<LockedRefreshToken, 'session'>> & { session?: Partial<SessionRow> };
    none?: boolean;
    granted?: boolean;
  } = {},
) {
  const clock = new FixedClock();
  const found: LockedRefreshToken | undefined = options.none
    ? undefined
    : {
        tokenId: 'token-1',
        expiresAt: new Date(clock.now().getTime() + 1000 * 3600),
        usedAt: null,
        ...options.found,
        session: session(options.found?.session),
      };
  const repository = {
    lockRefreshToken: vi.fn<SessionRepository['lockRefreshToken']>(async () => found),
    markTokenUsed: vi.fn<SessionRepository['markTokenUsed']>(async () => undefined),
    insertRefreshToken: vi.fn<SessionRepository['insertRefreshToken']>(async () => undefined),
    touchSession: vi.fn<SessionRepository['touchSession']>(async () => undefined),
    endSession: vi.fn<SessionRepository['endSession']>(async () => true),
    endUserSessions: vi.fn<SessionRepository['endUserSessions']>(async () => 2),
    hasGrant: vi.fn<SessionRepository['hasGrant']>(async () => options.granted ?? true),
  };
  const record = vi.fn<AuditService['record']>(async () => 'audit-id');
  const check = vi.fn<PublicCallLimiter['check']>(async () => undefined);
  const service = new SessionService(
    {
      transaction: (_tenant: unknown, work: (tx: unknown) => unknown) => work({}),
    } as DatabaseService,
    repository as unknown as SessionRepository,
    { record } as unknown as AuditService,
    clock,
    tokens,
    { check } as unknown as PublicCallLimiter,
  );
  return { service, repository, record, check, clock };
}

const fail = async (promise: Promise<unknown>) =>
  (await promise.then(
    () => undefined,
    (e: unknown) => e,
  )) as { status: number; code: string; options: { details?: Record<string, unknown> } };

const principal = {
  personId: 'user-1',
  sessionId: 'session-1',
  roleCode: 2 as const,
  societyId: 'soc-1',
  clientType: 'mobile' as const,
  viaSupportAccess: false,
  displayName: null,
};

describe('SessionService.refresh', () => {
  it('uses the token up, stores a new one and moves the idle deadline 30 days on', async () => {
    const t = build();
    const result = await RequestContext.run(
      { requestId: 'r1', language: 'en', ipAddress: '203.0.113.9' },
      () => t.service.refresh(PRESENTED, 'mobile'),
    );
    const now = t.clock.now();
    expect(t.check).toHaveBeenCalledWith('203.0.113.9', 'refresh');
    expect(t.repository.lockRefreshToken).toHaveBeenCalledWith(
      expect.anything(),
      tokens.refreshTokenHmac(PRESENTED),
    );
    expect(t.repository.markTokenUsed).toHaveBeenCalledWith(expect.anything(), 'token-1', now);
    const stored = t.repository.insertRefreshToken.mock.calls[0]![1];
    expect(stored.hmac.equals(tokens.refreshTokenHmac(result.refreshToken))).toBe(true);
    expect(stored.expiresAt.getTime()).toBe(now.getTime() + 30 * 86_400_000);
    expect(t.repository.touchSession).toHaveBeenCalledWith(
      expect.anything(),
      'session-1',
      now,
      stored.expiresAt,
    );
    const check = await tokens.checkAccessToken(result.accessToken, now);
    expect(check).toMatchObject({
      status: 'valid',
      claims: { personId: 'user-1', sessionId: 'session-1', roleCode: 2, societyId: 'soc-1' },
    });
  });

  it('refuses an unknown token', async () => {
    const t = build({ none: true });
    expect(await fail(t.service.refresh(PRESENTED, 'mobile'))).toMatchObject({
      status: 401,
      code: 'REFRESH_TOKEN_INVALID',
    });
    expect(t.repository.markTokenUsed).not.toHaveBeenCalled();
  });

  it('ends the session and audits when a used token comes back', async () => {
    const t = build({ found: { usedAt: new Date() } });
    expect(await fail(t.service.refresh(PRESENTED, 'mobile'))).toMatchObject({
      status: 401,
      code: 'REFRESH_TOKEN_REUSED',
    });
    expect(t.repository.endSession).toHaveBeenCalledWith(
      expect.anything(),
      'session-1',
      5,
      t.clock.now(),
    );
    expect(t.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'auth.token_reuse', entityId: 'user-1', outcome: 2 }),
    );
    expect(t.repository.insertRefreshToken).not.toHaveBeenCalled();
  });

  it('names the reason when the session had already ended', async () => {
    const ended = build({ found: { session: { endedAt: new Date(), endReason: 1 } } });
    expect(await fail(ended.service.refresh(PRESENTED, 'mobile'))).toMatchObject({
      status: 401,
      code: 'SESSION_ENDED',
      options: { details: { reason: 'logout' } },
    });
    // Even a used token on an ended session reports the end, not a reuse.
    const used = build({
      found: { usedAt: new Date(), session: { endedAt: new Date(), endReason: 2 } },
    });
    expect((await fail(used.service.refresh(PRESENTED, 'mobile'))).code).toBe('SESSION_ENDED');
    expect(used.repository.endSession).not.toHaveBeenCalled();
  });

  it('ends a session whose token or idle deadline has passed', async () => {
    const lapsed = build({ found: { expiresAt: new Date('2026-01-01T00:00:00Z') } });
    expect((await fail(lapsed.service.refresh(PRESENTED, 'mobile'))).code).toBe(
      'REFRESH_TOKEN_INVALID',
    );
    expect(lapsed.repository.endSession).toHaveBeenCalledWith(
      expect.anything(),
      'session-1',
      6,
      lapsed.clock.now(),
    );

    const idle = build({ found: { session: { idleExpiresAt: new Date('2026-01-01T00:00:00Z') } } });
    expect((await fail(idle.service.refresh(PRESENTED, 'mobile'))).code).toBe(
      'REFRESH_TOKEN_INVALID',
    );
  });

  it('does not renew a console session from a body token, nor a mobile one from a cookie', async () => {
    const consoleSession = build({ found: { session: { clientType: 2 } } });
    expect((await fail(consoleSession.service.refresh(PRESENTED, 'mobile'))).code).toBe(
      'REFRESH_TOKEN_INVALID',
    );
    expect(consoleSession.repository.markTokenUsed).not.toHaveBeenCalled();
    const mobile = build();
    expect((await fail(mobile.service.refresh(PRESENTED, 'console'))).code).toBe(
      'REFRESH_TOKEN_INVALID',
    );
    expect(mobile.repository.markTokenUsed).not.toHaveBeenCalled();
  });

  it('renews a console session from its cookie without moving the 12-hour end', async () => {
    const endsAt = new Date(new FixedClock().now().getTime() + 5 * 3600 * 1000);
    const t = build({
      found: {
        expiresAt: endsAt,
        session: {
          clientType: 2,
          idleExpiresAt: endsAt,
          absoluteExpiresAt: endsAt,
          activeRoleCode: 1,
          activeSocietyId: null,
        },
      },
      granted: true,
    });
    const result = await t.service.refresh(PRESENTED, 'console');
    expect(t.repository.insertRefreshToken).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ expiresAt: endsAt }),
    );
    expect(t.repository.touchSession).not.toHaveBeenCalled();
    expect(result.refreshCookie).toEqual({ value: result.refreshToken, maxAgeSeconds: 5 * 3600 });
  });

  it('ends a console session at its absolute deadline', async () => {
    const past = new Date('2026-01-01T00:00:00Z');
    const t = build({
      found: {
        session: {
          clientType: 2,
          idleExpiresAt: new Date('2027-01-01T00:00:00Z'),
          absoluteExpiresAt: past,
        },
      },
    });
    expect((await fail(t.service.refresh(PRESENTED, 'console'))).code).toBe(
      'REFRESH_TOKEN_INVALID',
    );
    expect(t.repository.endSession).toHaveBeenCalledWith(
      expect.anything(),
      'session-1',
      6,
      t.clock.now(),
    );
  });

  it('ends every session of a blocked or inactive person', async () => {
    for (const accountStatus of [AccountStatus.Blocked, AccountStatus.Inactive]) {
      const t = build({ found: { session: { accountStatus } } });
      expect(await fail(t.service.refresh(PRESENTED, 'mobile'))).toMatchObject({
        code: 'SESSION_ENDED',
        options: { details: { reason: 'blocked' } },
      });
      expect(t.repository.endUserSessions).toHaveBeenCalledWith(
        expect.anything(),
        'user-1',
        3,
        t.clock.now(),
      );
    }
  });

  it('ends the session when the grant behind the active role is gone', async () => {
    const t = build({ granted: false });
    expect(await fail(t.service.refresh(PRESENTED, 'mobile'))).toMatchObject({
      code: 'SESSION_ENDED',
      options: { details: { reason: 'admin_revoked' } },
    });
    expect(t.repository.hasGrant).toHaveBeenCalledWith(expect.anything(), 'user-1', 2, 'soc-1');
  });

  it('does not look for a grant when there is no context or the role is a parent role', async () => {
    for (const activeRoleCode of [null, 5]) {
      const t = build({ found: { session: { activeRoleCode, activeSocietyId: null } } });
      await t.service.refresh(PRESENTED, 'mobile');
      expect(t.repository.hasGrant).not.toHaveBeenCalled();
    }
  });
});

describe('SessionService.refresh repeated by a browser', () => {
  const ENDS = new Date(new FixedClock().now().getTime() + 5 * 3600 * 1000);
  const browser = { clientType: 2, idleExpiresAt: ENDS, absoluteExpiresAt: ENDS };
  const next = tokens.successorToken(PRESENTED);

  /** The presented token, used `agoMs` ago, and the stored token that replaced it. */
  function repeat(
    agoMs: number,
    options: { replacement?: Partial<LockedRefreshToken> | null; clientType?: number } = {},
  ) {
    const clock = new FixedClock();
    const owned = session({ ...browser, clientType: options.clientType ?? browser.clientType });
    const t = build();
    t.repository.lockRefreshToken.mockImplementation(async (_tx, hmac) => {
      if (hmac.equals(tokens.refreshTokenHmac(PRESENTED))) {
        const usedAt = new Date(clock.now().getTime() - agoMs);
        return { tokenId: 'token-1', expiresAt: ENDS, usedAt, session: owned };
      }
      if (options.replacement === null || !hmac.equals(next.hmac)) return undefined;
      return {
        tokenId: 'token-2',
        expiresAt: ENDS,
        usedAt: null,
        session: owned,
        ...options.replacement,
      };
    });
    return t;
  }

  it('replaces a browser token with one made from it, and a mobile token with a random one', async () => {
    const web = build({ found: { expiresAt: ENDS, session: browser } });
    expect((await web.service.refresh(PRESENTED, 'console')).refreshToken).toBe(next.token);
    expect(next.token).toMatch(/^rt_[\w-]{43}$/);
    const phone = build();
    expect((await phone.service.refresh(PRESENTED, 'mobile')).refreshToken).not.toBe(next.token);
  });

  it('hands out the same replacement again for 10 seconds, writing nothing', async () => {
    const t = repeat(10_000);
    const result = await t.service.refresh(PRESENTED, 'console');
    expect(result.refreshCookie).toEqual({ value: next.token, maxAgeSeconds: 5 * 3600 });
    expect(t.repository.markTokenUsed).not.toHaveBeenCalled();
    expect(t.repository.insertRefreshToken).not.toHaveBeenCalled();
    expect(t.repository.endSession).not.toHaveBeenCalled();
  });

  it.each([
    ['later than 10 seconds', 10_001, {}],
    ['once the replacement has been used', 0, { replacement: { usedAt: new Date() } }],
    ['when what replaced it is not stored', 0, { replacement: null }],
  ])('counts the token as copied %s', async (_case, ago, options) => {
    const t = repeat(ago, options);
    expect((await fail(t.service.refresh(PRESENTED, 'console'))).code).toBe('REFRESH_TOKEN_REUSED');
    expect(t.repository.endSession).toHaveBeenCalledWith(
      expect.anything(),
      'session-1',
      5,
      t.clock.now(),
    );
  });

  it('allows no repeat of a mobile token, from the body or as a cookie', async () => {
    for (const channel of ['mobile', 'console'] as const) {
      const t = repeat(0, { clientType: 1 });
      expect((await fail(t.service.refresh(PRESENTED, channel))).code).toBe('REFRESH_TOKEN_REUSED');
    }
  });

  it('still ends a repeat for a person who has been blocked', async () => {
    const t = repeat(0);
    t.repository.hasGrant.mockResolvedValue(false);
    expect((await fail(t.service.refresh(PRESENTED, 'console'))).code).toBe('SESSION_ENDED');
  });
});

describe('SessionService.logout and logoutAll', () => {
  it('ends this session and audits it', async () => {
    const t = build();
    await t.service.logout(principal);
    expect(t.repository.endSession).toHaveBeenCalledWith(
      expect.anything(),
      'session-1',
      1,
      t.clock.now(),
    );
    expect(t.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'auth.logout',
        entityId: 'user-1',
        after: { sessionsEnded: 1 },
      }),
    );
  });

  it('ends every session of the person and audits how many', async () => {
    const t = build();
    await t.service.logoutAll(principal);
    expect(t.repository.endUserSessions).toHaveBeenCalledWith(
      expect.anything(),
      'user-1',
      2,
      t.clock.now(),
    );
    expect(t.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'auth.logout_all', after: { sessionsEnded: 2 } }),
    );
  });
});
