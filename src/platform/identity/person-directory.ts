import { Injectable } from '@nestjs/common';
import { RoleName, type RoleCode } from '../../common/auth/roles.js';
import { DatabaseService, type Db } from '../database/index.js';
import { personName } from './person-name.js';

/** The person shape of an author stamp (API design 7.6). */
export interface PersonRef {
  id: string;
  displayName: string;
  roleName: string | null;
}

interface PersonRow {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
}

interface GrantRow {
  role_code: number;
  revoked_at: Date | null;
}

/**
 * The person for an author stamp. `roleName` is the role they hold now, the
 * highest if several, else the one they held last (`grants` newest first), and
 * `null` for a person who never held a role granted here.
 */
export function personRef(user: PersonRow, grants: readonly GrantRow[]): PersonRef {
  const held = grants.filter((grant) => grant.revoked_at === null);
  const role = held.length
    ? Math.min(...held.map((grant) => grant.role_code))
    : grants[0]?.role_code;
  return {
    id: user.id,
    displayName: personName(user.first_name, user.last_name) ?? user.email,
    roleName: role === undefined ? null : (RoleName[role as RoleCode] ?? null),
  };
}

/**
 * Who a person is, for other modules' author stamps. The `users` and
 * `role_assignments` tables stay private to Identity (SDD 9.3 rule 1).
 */
@Injectable()
export class PersonDirectory {
  constructor(private readonly database: DatabaseService) {}

  /**
   * The people with these IDs, by ID. A person who has since left still
   * shows their name. `roleName` is the role they hold now, the highest if
   * several, else the one they held last (see `personRef`); staff and parents
   * are named by the People module.
   */
  async describe(ids: readonly (string | null)[], db: Db = this.database.db) {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
    const people = new Map<string, PersonRef>();
    if (wanted.length === 0) return people;
    const users = await db
      .selectFrom('users')
      .select(['id', 'email', 'first_name', 'last_name'])
      .where('id', 'in', wanted)
      .execute();
    const grants = await db
      .selectFrom('role_assignments')
      .select(['user_id', 'role_code', 'revoked_at'])
      .where('user_id', 'in', wanted)
      .orderBy('created_at', 'desc')
      .execute();
    for (const user of users) {
      const mine = grants.filter((grant) => grant.user_id === user.id);
      people.set(user.id, personRef(user, mine));
    }
    return people;
  }

  /** The first name a person gave, trimmed, or `null` when they gave none (the greeting of the home screen). */
  async firstNameOf(id: string, db: Db = this.database.db): Promise<string | null> {
    const user = await db
      .selectFrom('users')
      .select('first_name')
      .where('id', '=', id)
      .executeTakeFirst();
    const name = user?.first_name?.trim();
    return name ? name : null;
  }

  /** The language each of these people chose, by ID: what their alerts are written in. */
  async preferredLanguages(
    ids: readonly string[],
    db: Db = this.database.db,
  ): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const users = await db
      .selectFrom('users')
      .select(['id', 'preferred_language'])
      .where('id', 'in', ids)
      .execute();
    return new Map(users.map((user) => [user.id, user.preferred_language]));
  }

  /** The sign-in emails of these people, by ID, for the one screen that shows a staff member's login to an admin. */
  async emails(ids: readonly string[], db: Db = this.database.db): Promise<Map<string, string>> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return new Map();
    const users = await db
      .selectFrom('users')
      .select(['id', 'email'])
      .where('id', 'in', wanted)
      .execute();
    return new Map(users.map((user) => [user.id, user.email]));
  }
}
