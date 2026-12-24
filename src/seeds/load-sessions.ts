/**
 * Signed-in devices for the load test: each is a session with its refresh token, as sign-in on the mobile app leaves
 * them, so the test starts with people who are already signed in, as on a school morning.
 */
import type { Kysely } from 'kysely';
import { newId } from '../common/ids/ids.js';
import { ClientType } from '../platform/identity/auth-codes.js';
import { MOBILE_SESSION_MS } from '../platform/identity/session-rules.js';
import { TokenService } from '../platform/identity/token.service.js';
import { insertRows, type LoadData, type LoadPerson } from './load.js';

/** Parents who browse, teachers who mark, and devices that open the app once each during the test. */
export const PARENT_SESSIONS = 300;
export const TEACHERS_PER_INSTITUTION = 5;
export const SIGN_IN_SESSIONS = 2_000;

export interface LoadFile {
  parents: { refreshToken: string; studentId: string }[];
  institutions: {
    id: string;
    owner: string;
    admin: string;
    /** A teacher's token, with the paper they teach. */
    teachers: { refreshToken: string; paperId: string }[];
    classIds: string[];
    sectionIds: string[];
    feeAccountIds: string[];
  }[];
  signIns: string[];
  emails: string[];
}

export async function writeLoadSessions(
  db: Kysely<unknown>,
  data: LoadData,
  secret: string,
  now: Date,
): Promise<LoadFile> {
  const tokens = new TokenService(undefined, 'load', secret);
  const expires = new Date(now.getTime() + MOBILE_SESSION_MS).toISOString();
  const sessions: Record<string, unknown>[] = [];
  const refreshTokens: Record<string, unknown>[] = [];
  const signIn = (person: LoadPerson, roleCode: number): string => {
    const id = newId();
    const { token, hmac } = tokens.newRefreshToken();
    sessions.push({
      id,
      user_id: person.userId,
      client_type: ClientType.Mobile,
      active_role_code: roleCode,
      active_society_id: person.societyId,
      idle_expires_at: expires,
    });
    refreshTokens.push({
      id: newId(),
      session_id: id,
      token_hmac: `\\x${hmac.toString('hex')}`,
      expires_at: expires,
    });
    return token;
  };

  // Spread the browsing parents over every Institution.
  const step = Math.max(1, Math.floor(data.parents.length / PARENT_SESSIONS));
  const file: LoadFile = {
    parents: data.parents
      .filter((_, i) => i % step === 0)
      .slice(0, PARENT_SESSIONS)
      .map((parent) => ({ refreshToken: signIn(parent, 5), studentId: parent.studentId })),
    institutions: data.institutions.map((institution) => ({
      id: institution.id,
      owner: signIn(institution.owner, 2),
      admin: signIn(institution.admin, 3),
      teachers: institution.teachers.slice(0, TEACHERS_PER_INSTITUTION).map((teacher, s) => ({
        refreshToken: signIn(teacher, 4),
        paperId: institution.paperIds[s]!,
      })),
      classIds: institution.classIds,
      sectionIds: institution.sectionIds,
      feeAccountIds: institution.feeAccountIds,
    })),
    signIns: Array.from({ length: SIGN_IN_SESSIONS }, (_, i) =>
      signIn(data.parents[i % data.parents.length]!, 5),
    ),
    emails: data.parents.map((parent) => parent.email),
  };

  await insertRows(db, 'auth_sessions', sessions);
  await insertRows(db, 'refresh_tokens', refreshTokens);
  return file;
}
