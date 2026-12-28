import type { RefreshCookie } from './console-cookie.js';
import { personName } from './person-name.js';
import { reportedStatus, userTypeFor } from './auth-codes.js';
import type { ContextChoice } from './contexts.js';
import type { LoginUser } from './identity.repository.js';
import type { SignedAccessToken } from './token.service.js';

/** What AUTH-02 and AUTH-04 return on a signed-in session (API design 10.2). */
export interface LoginResult {
  userType: number | null;
  userTypeName: string | null;
  accessToken: string;
  accessTokenExpiresAt: string;
  /** Null in a browser, which receives it as a cookie. */
  refreshToken: string | null;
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

/** A sign-in with its session. A browser gets the refresh token as `refreshCookie` and none in the body. */
export interface SignedIn {
  result: LoginResult;
  refreshCookie: RefreshCookie | null;
}

export function buildLoginResult(input: {
  user: LoginUser;
  sessionId: string;
  contexts: ContextChoice[];
  active: ContextChoice | null;
  accessToken: SignedAccessToken;
  refreshToken: string | null;
}): LoginResult {
  const { user, active } = input;
  return {
    ...userTypeFor(active?.roleCode ?? null),
    accessToken: input.accessToken.token,
    accessTokenExpiresAt: input.accessToken.expiresAt.toISOString(),
    refreshToken: input.refreshToken,
    session: {
      id: input.sessionId,
      activeContext: active,
    },
    person: {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      preferredLanguage: user.preferredLanguage,
      accountStatus: reportedStatus(user.accountStatus),
    },
    contexts: input.contexts,
    requiredNotices: [],
  };
}

/** The name the audit log shows for a person. */
export function displayName(user: LoginUser): string | null {
  return personName(user.firstName, user.lastName);
}
