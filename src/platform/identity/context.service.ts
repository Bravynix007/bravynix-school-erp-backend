import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import { fieldError } from '../../common/validation/field-error.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService } from '../audit/index.js';
import { DatabaseService } from '../database/index.js';
import { AuthCode, endReasonName, reportedStatus, userTypeFor } from './auth-codes.js';
import {
  accessBlockedIn,
  CONSOLE_CONTEXT,
  findContext,
  schoolContexts,
  type ContextChoice,
} from './contexts.js';
import { IdentityRepository } from './identity.repository.js';
import { SessionRepository } from './session.repository.js';
import type { SwitchContextDto } from './switch-context.dto.js';
import type { UpdateMeDto } from './update-me.dto.js';
import { TokenService } from './token.service.js';

export interface MeResult {
  userType: number | null;
  userTypeName: string | null;
  session: { id: string; activeContext: ContextChoice | null };
  person: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    preferredLanguage: string;
    accountStatus: number;
  };
  contexts: ContextChoice[];
  requiredNotices: never[];
}

export interface SwitchResult {
  accessToken: string;
  accessTokenExpiresAt: string;
  activeContext: ContextChoice;
  userType: number | null;
  userTypeName: string | null;
}

/** ME-01, ME-02 and AUTH-06 (API design 6.3, 10.4): who the caller is and which role the session acts as. */
@Injectable()
export class ContextService {
  constructor(
    private readonly database: DatabaseService,
    private readonly identity: IdentityRepository,
    private readonly sessions: SessionRepository,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly tokens: TokenService,
  ) {}

  async me(principal: Principal): Promise<MeResult> {
    const { db } = this.database;
    const user = await this.identity.findUserById(db, principal.personId);
    // The verifier has just read this person's session; a missing row is a deleted account.
    if (!user) throw AppException.unauthorized();
    const grants = await this.sessions.activeGrants(db, user.id);
    // A Super Admin session has the console's one context; a school session, phone or web, has the school ones.
    const contexts =
      principal.roleCode === RoleCode.SuperAdmin ? [CONSOLE_CONTEXT] : schoolContexts(grants);
    return {
      ...userTypeFor(principal.roleCode),
      session: { id: principal.sessionId, activeContext: activeOf(principal, contexts) },
      person: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        preferredLanguage: user.preferredLanguage,
        accountStatus: reportedStatus(user.accountStatus),
      },
      contexts,
      requiredNotices: [],
    };
  }

  /** ME-02: the person's language, which the app shows and their alerts are written in. */
  async changeLanguage(principal: Principal, request: UpdateMeDto): Promise<MeResult> {
    await this.identity.setLanguage(
      this.database.db,
      principal.personId,
      request.preferredLanguage,
    );
    return this.me(principal);
  }

  async switchContext(principal: Principal, request: SwitchContextDto): Promise<SwitchResult> {
    // A Super Admin session has one context and never leaves it for a school role.
    if (principal.roleCode === RoleCode.SuperAdmin) throw AppException.forbidden();
    const societyId = this.checkPairing(request);

    const { db } = this.database;
    const grants = await this.sessions.activeGrants(db, principal.personId);
    const chosen = findContext(schoolContexts(grants), request.roleCode, societyId);
    if (!chosen) throw AppException.forbidden(AuthCode.CONTEXT_NOT_AVAILABLE);
    // A staff record blocked from its profile (STF-06) refuses the role here; a section block does not (API design 10.4).
    if (accessBlockedIn(grants, request.roleCode, societyId)) {
      throw AppException.forbidden(ErrorCode.ACCESS_BLOCKED);
    }

    const now = this.clock.now();
    await this.database.transaction({}, async (tx) => {
      const moved = await this.sessions.setActiveContext(
        tx,
        principal.sessionId,
        request.roleCode,
        societyId,
      );
      if (!moved) {
        // The session ended after the guard read it: answer as the guard would on the next call.
        const ended = await this.sessions.findSession(tx, principal.sessionId);
        throw AppException.unauthorized(ErrorCode.SESSION_ENDED, {
          reason: endReasonName(ended?.endReason ?? null),
        });
      }
      await this.audit.record(tx, {
        action: 'auth.context_switch',
        institutionId: null,
        societyId: null,
        entityType: 'user',
        entityId: principal.personId,
        actor: { userId: principal.personId, roleCode: principal.roleCode, displayName: null },
        before: { roleCode: principal.roleCode, societyId: principal.societyId },
        after: { roleCode: request.roleCode, societyId },
      });
    });
    const signed = await this.tokens.signAccessToken(
      {
        personId: principal.personId,
        sessionId: principal.sessionId,
        roleCode: request.roleCode,
        societyId,
        clientType: principal.clientType,
      },
      now,
    );
    return {
      ...userTypeFor(request.roleCode),
      accessToken: signed.token,
      accessTokenExpiresAt: signed.expiresAt.toISOString(),
      activeContext: chosen,
    };
  }

  /** Roles 2 to 4 name a Society; role 5 is the person, across Societies, and names none. */
  private checkPairing(request: SwitchContextDto): string | null {
    if (request.roleCode === 5) {
      if (request.societyId != null) {
        throw AppException.validation([fieldError('societyId', FieldErrorCode.FIELD_NOT_ALLOWED)]);
      }
      return null;
    }
    if (request.societyId == null) {
      throw AppException.validation([fieldError('societyId', FieldErrorCode.REQUIRED)]);
    }
    return request.societyId;
  }
}

/** The listed context the session acts in; none when the role was taken away since. */
function activeOf(principal: Principal, contexts: readonly ContextChoice[]): ContextChoice | null {
  return principal.roleCode === null
    ? null
    : (findContext(contexts, principal.roleCode, principal.societyId) ?? null);
}
