import type { Principal } from '../../common/auth/access-token-verifier.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../audit/index.js';
import type { DatabaseService } from '../database/index.js';
import { AccountStatus } from './auth-codes.js';
import { ContextService } from './context.service.js';
import type { IdentityRepository, LoginUser } from './identity.repository.js';
import type { Grant, SessionRepository, SessionRow } from './session.repository.js';
import { TokenService } from './token.service.js';

/** The rules of AUTH-06, ME-01 and ME-02 with the database replaced; the SQL is covered by the integration tests. */
const tokens = new TokenService(undefined, 'k1', 'a'.repeat(32));
const SOCIETY = '0192b0e0-0000-7000-8000-0000000000a1';
const OTHER = '0192b0e0-0000-7000-8000-0000000000b1';

const user: LoginUser = {
  id: 'user-1',
  email: 'asha@two-worlds.test',
  firstName: 'Asha',
  lastName: 'Rao',
  accountStatus: AccountStatus.Pending,
  preferredLanguage: 'en',
  lockedUntil: null,
};
const principal = (patch: Partial<Principal> = {}): Principal => ({
  personId: 'user-1',
  sessionId: 'session-1',
  roleCode: null,
  societyId: null,
  clientType: 'mobile',
  viaSupportAccess: false,
  displayName: null,
  ...patch,
});

function build(
  grants: Grant[],
  found: LoginUser | null = user,
  options: { moved?: boolean; ended?: SessionRow } = {},
) {
  const clock = new FixedClock();
  const sessions = {
    activeGrants: vi.fn<SessionRepository['activeGrants']>(async () => grants),
    setActiveContext: vi.fn<SessionRepository['setActiveContext']>(
      async () => options.moved ?? true,
    ),
    findSession: vi.fn<SessionRepository['findSession']>(async () => options.ended),
  };
  const identity = {
    findUserById: vi.fn<IdentityRepository['findUserById']>(async () => found ?? undefined),
    setLanguage: vi.fn<IdentityRepository['setLanguage']>(async () => undefined),
  };
  const record = vi.fn<AuditService['record']>(async () => 'audit-id');
  const service = new ContextService(
    {
      db: {},
      transaction: (_tenant: unknown, work: (tx: unknown) => unknown) => work({}),
    } as DatabaseService,
    identity as unknown as IdentityRepository,
    sessions as unknown as SessionRepository,
    { record } as unknown as AuditService,
    clock,
    tokens,
  );
  return { service, sessions, identity, record, clock };
}

const sa: Grant = {
  roleCode: 1,
  societyId: null,
  societyName: null,
  institutionId: null,
  ownersBlocked: false,
  staffBlocked: false,
  accessBlocked: false,
};

const fail = async (promise: Promise<unknown>) =>
  (await promise.then(
    () => undefined,
    (e: unknown) => e,
  )) as { status: number; code: string; options: { errors?: { field: string; code: string }[] } };

const owner: Grant = {
  roleCode: 2,
  societyId: SOCIETY,
  societyName: 'North Trust',
  institutionId: null,
  ownersBlocked: false,
  staffBlocked: false,
  accessBlocked: false,
};
const admin: Grant = {
  roleCode: 3,
  societyId: OTHER,
  societyName: 'South Trust',
  institutionId: 'ins-1',
  ownersBlocked: false,
  staffBlocked: false,
  accessBlocked: false,
};

describe('ContextService.me', () => {
  it('reports the person, the active context and the school contexts', async () => {
    const t = build([owner, admin]);
    const me = await t.service.me(principal({ roleCode: 2, societyId: SOCIETY }));
    expect(me).toMatchObject({
      userType: 2,
      userTypeName: 'society_owner',
      session: {
        id: 'session-1',
        activeContext: { roleCode: 2, societyId: SOCIETY, societyName: 'North Trust' },
      },
      // A Pending account is shown as Active, as at login.
      person: { id: 'user-1', email: user.email, accountStatus: 1 },
      contexts: [
        { roleCode: 2, societyId: SOCIETY, societyName: 'North Trust', isBlocked: false },
        { roleCode: 3, societyId: OTHER, societyName: 'South Trust', isBlocked: false },
      ],
      requiredNotices: [],
    });
  });

  it('flags the active context while a block stops the role there', async () => {
    const blocked: Grant = { ...owner, ownersBlocked: true };
    const me = await build([blocked, admin]).service.me(
      principal({ roleCode: 2, societyId: SOCIETY }),
    );
    expect(me.session.activeContext).toMatchObject({ roleCode: 2, isBlocked: true });
    expect(me.contexts.map((context) => context.isBlocked)).toEqual([true, false]);
  });

  it('has no active context before one is chosen', async () => {
    const me = await build([owner, admin]).service.me(principal());
    expect(me).toMatchObject({ userType: null, session: { activeContext: null } });
  });

  it('shows the console its one Super Admin context only', async () => {
    const consoleView = await build([sa, owner]).service.me(
      principal({ clientType: 'console', roleCode: 1 }),
    );
    expect(consoleView.contexts).toEqual([
      { roleCode: 1, societyId: null, societyName: null, isBlocked: false },
    ]);
  });

  it('lists a school session on the web the same contexts as on the phone', async () => {
    const t = build([sa, owner, admin]);
    const web = await t.service.me(
      principal({ clientType: 'console', roleCode: 2, societyId: SOCIETY }),
    );
    // A grant of role 1 is never offered to a school session: it needs the authenticator.
    expect(web.contexts.map((context) => context.roleCode)).toEqual([2, 3]);
    expect(web.session.activeContext).toMatchObject({ roleCode: 2, societyId: SOCIETY });
  });

  it('refuses a token whose person no longer exists', async () => {
    const error = await fail(build([], null).service.me(principal()));
    expect(error).toMatchObject({ status: 401 });
  });
});

describe('ContextService.changeLanguage', () => {
  it("saves the caller's own language and answers who they are", async () => {
    const t = build([owner], { ...user, preferredLanguage: 'kn' });
    const me = await t.service.changeLanguage(principal(), { preferredLanguage: 'kn' });
    expect(t.identity.setLanguage).toHaveBeenCalledWith(expect.anything(), 'user-1', 'kn');
    expect(me.person.preferredLanguage).toBe('kn');
  });
});

describe('ContextService.switchContext', () => {
  it('moves the session, audits it and signs a token for the new context', async () => {
    const t = build([owner, admin]);
    const result = await t.service.switchContext(principal({ roleCode: 2, societyId: SOCIETY }), {
      roleCode: 3,
      societyId: OTHER,
    });
    expect(t.sessions.setActiveContext).toHaveBeenCalledWith(
      expect.anything(),
      'session-1',
      3,
      OTHER,
    );
    expect(t.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'auth.context_switch',
        entityId: 'user-1',
        before: { roleCode: 2, societyId: SOCIETY },
        after: { roleCode: 3, societyId: OTHER },
      }),
    );
    expect(result).toMatchObject({
      userType: 3,
      userTypeName: 'institution_admin',
      activeContext: {
        roleCode: 3,
        societyId: OTHER,
        societyName: 'South Trust',
        isBlocked: false,
      },
    });
    const check = await tokens.checkAccessToken(result.accessToken, t.clock.now());
    expect(check).toMatchObject({
      claims: { roleCode: 3, societyId: OTHER, sessionId: 'session-1' },
    });
  });

  it('refuses a role without a grant, the Super Admin grant on mobile, and roles 4 and 5 for now', async () => {
    const t = build([owner, sa]);
    for (const body of [
      { roleCode: 3, societyId: SOCIETY },
      { roleCode: 2, societyId: OTHER },
      { roleCode: 4, societyId: SOCIETY },
      { roleCode: 5 },
    ]) {
      expect(await fail(t.service.switchContext(principal(), body))).toMatchObject({
        status: 403,
        code: 'CONTEXT_NOT_AVAILABLE',
      });
    }
    expect(t.sessions.setActiveContext).not.toHaveBeenCalled();
  });

  it('refuses a context whose staff record is blocked with 403 ACCESS_BLOCKED, and moves nothing', async () => {
    const blocked: Grant = { ...admin, accessBlocked: true };
    const t = build([owner, blocked]);
    expect(
      await fail(
        t.service.switchContext(principal({ roleCode: 2, societyId: SOCIETY }), {
          roleCode: 3,
          societyId: OTHER,
        }),
      ),
    ).toMatchObject({ status: 403, code: 'ACCESS_BLOCKED' });
    expect(t.sessions.setActiveContext).not.toHaveBeenCalled();
    expect(t.record).not.toHaveBeenCalled();
  });

  it('answers SESSION_ENDED, with the reason, when the session ended a moment ago', async () => {
    const ended = { endReason: 1 } as SessionRow;
    const t = build([owner], user, { moved: false, ended });
    const error = await fail(
      t.service.switchContext(principal({ roleCode: 2, societyId: SOCIETY }), {
        roleCode: 2,
        societyId: SOCIETY,
      }),
    );
    expect(error).toMatchObject({
      status: 401,
      code: 'SESSION_ENDED',
      options: { details: { reason: 'logout' } },
    });
    expect(t.record).not.toHaveBeenCalled();
  });

  it('moves a browser session to another school role and keeps it a browser session', async () => {
    const t = build([owner, admin]);
    const result = await t.service.switchContext(
      principal({ clientType: 'console', roleCode: 2, societyId: SOCIETY }),
      { roleCode: 3, societyId: OTHER },
    );
    const check = await tokens.checkAccessToken(result.accessToken, t.clock.now());
    expect(check).toMatchObject({ claims: { roleCode: 3, clientType: 'console' } });
  });

  it('refuses a Super Admin session before it looks at anything else', async () => {
    const t = build([owner]);
    const error = await fail(
      t.service.switchContext(principal({ clientType: 'console', roleCode: 1 }), {
        roleCode: 2,
        societyId: SOCIETY,
      }),
    );
    expect(error).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(t.sessions.activeGrants).not.toHaveBeenCalled();
  });

  it('treats a null societyId as absent: required for roles 2 to 4, fine for role 5', async () => {
    const t = build([owner]);
    const missing = await fail(
      t.service.switchContext(principal(), { roleCode: 2, societyId: null }),
    );
    expect(missing).toMatchObject({
      status: 400,
      options: { errors: [{ field: 'societyId', code: 'REQUIRED' }] },
    });
    // Role 5 is never available yet, but a null Society is not what refuses it.
    const parent = await fail(
      t.service.switchContext(principal(), { roleCode: 5, societyId: null }),
    );
    expect(parent).toMatchObject({ status: 403, code: 'CONTEXT_NOT_AVAILABLE' });
  });

  it('asks for a Society on roles 2 to 4 and forbids one on role 5', async () => {
    const t = build([owner]);
    const missing = await fail(t.service.switchContext(principal(), { roleCode: 2 }));
    expect(missing).toMatchObject({
      status: 400,
      options: { errors: [{ field: 'societyId', code: 'REQUIRED' }] },
    });
    const extra = await fail(
      t.service.switchContext(principal(), { roleCode: 5, societyId: SOCIETY }),
    );
    expect(extra).toMatchObject({
      status: 400,
      options: { errors: [{ field: 'societyId', code: 'FIELD_NOT_ALLOWED' }] },
    });
  });
});
