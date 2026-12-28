import { HttpStatus, Injectable } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { RoleCode } from '../../common/auth/roles.js';
import { newId } from '../../common/ids/ids.js';
import { RequestContext } from '../../common/request-context/request-context.js';
import { Clock } from '../../common/time/clock.js';
import { AuditOutcome, AuditService } from '../audit/index.js';
import { DatabaseService, type Tx } from '../database/index.js';
import { AccountStatus, AuthCode, ClientType, sessionChannel } from './auth-codes.js';
import { schoolContexts, onlyContext, type ContextChoice } from './contexts.js';
import { BackgroundMailer } from './background-mailer.js';
import {
  canReceiveCode,
  IdentityRepository,
  type LiveChallenge,
  type LoginUser,
  NIL_UUID,
} from './identity.repository.js';
import { buildLoginResult, displayName, type SignedIn } from './login-result.js';
import { lockoutEmail } from './lockout-email.js';
import { MfaService, type MfaStart } from './mfa.service.js';
import { OtpHasher } from './otp-hasher.js';
import { lockSecondsFor, OTP_LIMITS } from './otp-limits.js';
import { PublicCallLimiter } from './public-call-limiter.js';
import { CONSOLE_SESSION_MS, MOBILE_SESSION_MS } from './session-rules.js';
import { requestIp } from './request-ip.js';
import { SessionRepository } from './session.repository.js';
import { latest, secondsUntil } from './time-rules.js';
import type { EmailMessage } from '../email/email-sender.js';
import { TokenService } from './token.service.js';
import type { DeviceDto } from './verify-otp.dto.js';

export interface VerifyRequest {
  email: string;
  code: string;
  clientType: ClientType;
  device?: DeviceDto;
}

/** AUTH-02 for a Super Admin on a browser: no session yet, only the token for the authenticator step. */
export interface MfaRequired extends MfaStart {
  mfaRequired: true;
}

const NO_CODE = Buffer.alloc(32);

type Refused = { kind: 'refused'; error: AppException; mail?: EmailMessage };
type Outcome =
  | Refused
  | {
      kind: 'signedIn';
      user: LoginUser;
      sessionId: string;
      contexts: ContextChoice[];
      active: ContextChoice | null;
      now: Date;
      expiresAt: Date;
    }
  | { kind: 'mfaRequired'; mfa: MfaStart };

/**
 * AUTH-02: verify a login code and start a session (API design 10.2, DDD
 * 13.1). The wrong-try count and the lock are kept per email, over all live
 * codes (30 minutes, and 24 hours from the third lockout within 24 hours), and the answers for an unknown email are the same as for a
 * registered one, so no answer tells them apart (I-07).
 *
 * A sign-in gets its session here, on the phone for 30 days from last use and in
 * a browser for 12 hours. A Super Admin on a browser gets a 5-minute token
 * instead and finishes with the authenticator (AUTH-03/04, MfaService).
 */
@Injectable()
export class LoginService {
  constructor(
    private readonly database: DatabaseService,
    private readonly identity: IdentityRepository,
    private readonly sessions: SessionRepository,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly hasher: OtpHasher,
    private readonly tokens: TokenService,
    private readonly limiter: PublicCallLimiter,
    private readonly mailer: BackgroundMailer,
    private readonly mfa: MfaService,
  ) {}

  async verify(request: VerifyRequest): Promise<SignedIn | MfaRequired> {
    const email = request.email.trim().toLowerCase();
    const ip = requestIp();
    // First, before a connection is held for anything else: every call counts.
    await this.limiter.check(ip);

    const refresh = this.tokens.newRefreshToken();
    const outcome = await this.database.transaction({}, (tx) =>
      this.verifyInTransaction(tx, email, request, ip, refresh.hmac),
    );
    // Wrong codes are saved above, so the refusal is raised only after the commit.
    if (outcome.kind === 'refused') {
      // After the commit, off the request: the answer is the same with or without an account.
      if (outcome.mail) this.mailer.send(outcome.mail);
      throw outcome.error;
    }

    if (outcome.kind === 'mfaRequired') return { mfaRequired: true, ...outcome.mfa };

    const { user, sessionId, contexts, active, now, expiresAt } = outcome;
    const browser = request.clientType === ClientType.Console;
    const accessToken = await this.tokens.signAccessToken(
      {
        personId: user.id,
        sessionId,
        roleCode: active?.roleCode ?? null,
        societyId: active?.societyId ?? null,
        clientType: browser ? 'console' : 'mobile',
      },
      this.clock.now(),
    );
    return {
      result: buildLoginResult({
        user,
        sessionId,
        contexts,
        active,
        accessToken,
        refreshToken: browser ? null : refresh.token,
      }),
      refreshCookie: browser
        ? { value: refresh.token, maxAgeSeconds: secondsUntil(expiresAt, now) }
        : null,
    };
  }

  private async verifyInTransaction(
    tx: Tx,
    email: string,
    request: VerifyRequest,
    ip: string | null,
    refreshHmac: Buffer,
  ): Promise<Outcome> {
    const now = this.clock.now();
    const emailHmac = this.hasher.email(email);

    // One attempt at a time per email, so two parallel guesses cannot both be
    // counted as the first. A busy email is answered at once, without waiting.
    if (!(await this.identity.tryLockEmail(tx, emailHmac))) {
      return {
        kind: 'refused',
        error: new AppException(HttpStatus.TOO_MANY_REQUESTS, ErrorCode.RATE_LIMITED, {
          retryAfterSeconds: 1,
        }),
      };
    }

    const user = await this.identity.findUserByEmail(tx, email);
    const lockedUntil = latest(
      user?.lockedUntil,
      await this.identity.activeChallengeLock(tx, emailHmac, now),
    );
    if (lockedUntil && lockedUntil > now) {
      return refused(HttpStatus.LOCKED, AuthCode.AUTH_LOCKED, secondsUntil(lockedUntil, now));
    }

    const live = await this.identity.liveChallenges(tx, emailHmac, now);
    // Nothing to try: never asked, used, replaced, expired or out of tries.
    if (live.length === 0) return refused(HttpStatus.UNAUTHORIZED, AuthCode.OTP_EXPIRED);

    const matched = this.findMatch(live, email, request.code);
    if (!matched) return this.recordWrongCode(tx, emailHmac, user, live, now);

    // From here the code was right; only the mailbox owner can hold it.
    if (!user || matched.userId !== user.id) {
      // Cannot happen (a code is only stored for an account); refuse like a wrong code.
      return this.recordWrongCode(tx, emailHmac, user, live, now);
    }
    if (user.accountStatus === AccountStatus.Blocked) {
      await this.identity.consumeChallenge(tx, emailHmac, matched.id, now);
      await this.identity.clearFailures(tx, user.id);
      return refused(HttpStatus.FORBIDDEN, AuthCode.ACCOUNT_BLOCKED);
    }

    const allGrants = await this.sessions.activeGrants(tx, user.id);
    const browser = request.clientType === ClientType.Console;
    await this.identity.consumeChallenge(tx, emailHmac, matched.id, now);

    if (browser && allGrants.some((grant) => grant.roleCode === RoleCode.SuperAdmin)) {
      // The email code is spent; the authenticator step finishes the sign-in.
      await this.identity.clearFailures(tx, user.id);
      // Too many wrong authenticator codes closed the console to this person for a while.
      const locked = await this.mfa.activeLock(tx, user.id, now);
      if (locked)
        return refused(HttpStatus.LOCKED, AuthCode.AUTH_LOCKED, secondsUntil(locked, now));
      return { kind: 'mfaRequired', mfa: await this.mfa.begin(tx, user.id, now) };
    }

    await this.identity.recordLogin(tx, user.id, now);

    // One context starts the session in it; several wait for the role chooser (AUTH-06).
    const contexts = schoolContexts(allGrants);
    const active = onlyContext(contexts);
    const sessionId = newId();
    // A browser session ends 12 hours from sign-in; a phone session moves on with each use.
    const expiresAt = new Date(now.getTime() + (browser ? CONSOLE_SESSION_MS : MOBILE_SESSION_MS));
    // Only a phone names its device; a browser's body is not checked for one.
    const device = browser ? undefined : request.device;
    await this.sessions.createSession(tx, {
      id: sessionId,
      userId: user.id,
      clientType: request.clientType,
      activeRoleCode: active?.roleCode ?? null,
      activeSocietyId: active?.societyId ?? null,
      now,
      idleExpiresAt: expiresAt,
      absoluteExpiresAt: browser ? expiresAt : null,
      ip,
      userAgent: RequestContext.current()?.userAgent?.slice(0, 300) ?? null,
      deviceLabel: device?.label ?? null,
    });
    await this.sessions.insertRefreshToken(tx, {
      id: newId(),
      sessionId,
      hmac: refreshHmac,
      expiresAt,
      now,
    });
    await this.audit.record(tx, {
      action: 'auth.login',
      institutionId: null,
      societyId: null,
      entityType: 'user',
      entityId: user.id,
      actor: {
        userId: user.id,
        roleCode: active?.roleCode ?? null,
        displayName: displayName(user),
      },
      after: {
        channel: sessionChannel(request.clientType, active?.roleCode ?? null),
        ...(browser ? {} : { platform: device?.platform ?? null }),
      },
    });
    return { kind: 'signedIn', user, sessionId, contexts, active, now, expiresAt };
  }

  /**
   * Compares the code with every live code, whatever the first comparison
   * says, so the time taken does not show which code matched or how many
   * there were.
   */
  private findMatch(live: LiveChallenge[], email: string, code: string): LiveChallenge | null {
    const submitted = this.hasher.code(email, code);
    let matched: LiveChallenge | null = null;
    for (const challenge of live) {
      const equal = timingSafeEqual(submitted, challenge.codeHmac ?? NO_CODE);
      if (equal && challenge.codeHmac !== null && matched === null) matched = challenge;
    }
    return matched;
  }

  private async recordWrongCode(
    tx: Tx,
    emailHmac: Buffer,
    user: LoginUser | undefined,
    live: LiveChallenge[],
    now: Date,
  ): Promise<Outcome> {
    const tries = Math.max(...live.map((challenge) => challenge.attemptCount)) + 1;
    const locked = tries >= OTP_LIMITS.attemptsPerCode;
    // Every live code shows the same count; at the limit they are all out of tries.
    await this.identity.setAttemptCount(
      tx,
      live.map((c) => c.id),
      tries,
    );
    if (locked) {
      const since = new Date(now.getTime() - OTP_LIMITS.lockoutWindowSeconds * 1000);
      // This lockout counts too; the email is held by the lock taken at the start, so the count is exact.
      const lockouts = (await this.identity.lockoutsSince(tx, emailHmac, since)) + 1;
      const lockSeconds = lockSecondsFor(lockouts);
      const until = new Date(now.getTime() + lockSeconds * 1000);
      await this.identity.recordLockout(tx, emailHmac, until, now);
      await this.identity.lockChallenges(tx, emailHmac, until, since);
      // The update runs for an unknown email too (a nil id matches no row), so the work is the same.
      await this.identity.setUserFailures(tx, user?.id ?? NIL_UUID, 0, until);
      // The same entry for a registered and an unknown email.
      await this.audit.record(tx, {
        action: 'auth.lockout',
        institutionId: null,
        societyId: null,
        outcome: AuditOutcome.Denied,
        ...(user ? { entityType: 'user', entityId: user.id } : {}),
        actor: { userId: null, roleCode: null, displayName: null },
        after: { lockoutsIn24Hours: lockouts, lockSeconds },
      });
      const outcome = refused(HttpStatus.UNAUTHORIZED, AuthCode.OTP_ATTEMPTS_EXCEEDED, lockSeconds);
      // Only a registered person is told; an unknown email gets no mail.
      return user && canReceiveCode(user.accountStatus)
        ? { ...outcome, mail: lockoutEmail(user.email, lockSeconds) }
        : outcome;
    }
    await this.identity.setUserFailures(tx, user?.id ?? NIL_UUID, tries, null);
    return {
      kind: 'refused',
      error: new AppException(HttpStatus.UNAUTHORIZED, AuthCode.OTP_INVALID, {
        details: { attemptsLeft: OTP_LIMITS.attemptsPerCode - tries },
      }),
    };
  }
}

function refused(status: HttpStatus, code: string, retryAfterSeconds?: number): Refused {
  return { kind: 'refused', error: new AppException(status, code, { retryAfterSeconds }) };
}
