import { Injectable } from '@nestjs/common';
import { sql, type ExpressionBuilder } from 'kysely';
import { containsPattern, type SortKey } from '../../common/pagination/pagination.js';
import { DatabaseService, type Database, type Db, type Tx } from '../database/index.js';
import { reportedStatus, SessionEndReason } from './auth-codes.js';
import { personName } from './person-name.js';
import { SessionRepository, type GuardedChild } from './session.repository.js';

/**
 * What the Identity module tells other modules about a person's grants. The
 * `role_assignments` table stays private to Identity (SDD 9.3 rule 1).
 * A caller that holds a transaction passes it as `db`, so the lookup does not take a second pool connection.
 */
@Injectable()
export class GrantDirectory {
  constructor(
    private readonly database: DatabaseService,
    private readonly sessions: SessionRepository,
  ) {}

  /** The active students a person guards, in any Society (API design 5.4): what a parent's request resolves a child from. */
  guardedChildren(userId: string): Promise<GuardedChild[]> {
    return this.sessions.guardedChildren(this.database.db, userId);
  }

  /** The Institutions an Institution Admin holds an active grant for in one Society. */
  async adminInstitutionIds(userId: string, societyId: string): Promise<string[]> {
    const rows = await this.database.db
      .selectFrom('role_assignments')
      .select('institution_id')
      .where('user_id', '=', userId)
      .where('role_code', '=', 3)
      .where('society_id', '=', societyId)
      .where('revoked_at', 'is', null)
      .execute();
    return rows.flatMap((row) => (row.institution_id === null ? [] : [row.institution_id]));
  }

  /**
   * The Society's Owners and the Admins of one Institution (of every Institution of the Society when `institutionId`
   * is null), ids only, each once: whom a notice to the Society's administrators reaches.
   */
  async adminIdsOf(
    societyId: string,
    institutionId: string | null,
    db: Db = this.database.db,
  ): Promise<string[]> {
    return (await this.adminsOf(societyId, institutionId, db)).map((admin) => admin.userId);
  }

  /**
   * The same people with the role each holds: 2 Owner or 3 Admin (an Owner who is also an Admin is one 2), and for an
   * Admin the staff record the grant is tied to, whose block stops the Admin too.
   */
  async adminsOf(
    societyId: string,
    institutionId: string | null,
    db: Db = this.database.db,
  ): Promise<{ userId: string; roleCode: number; staffMemberId: string | null }[]> {
    const rows = await db
      .selectFrom('role_assignments')
      .select(['user_id', 'role_code', 'staff_member_id'])
      .where('society_id', '=', societyId)
      .where('revoked_at', 'is', null)
      .where((eb) =>
        institutionId === null
          ? eb('role_code', 'in', [2, 3])
          : eb.or([
              eb('role_code', '=', 2),
              eb.and([eb('role_code', '=', 3), eb('institution_id', '=', institutionId)]),
            ]),
      )
      .execute();
    const found = new Map<string, { roleCode: number; staffMemberIds: string[] }>();
    for (const row of rows) {
      const held = found.get(row.user_id) ?? { roleCode: row.role_code, staffMemberIds: [] };
      held.roleCode = Math.min(held.roleCode, row.role_code);
      if (row.role_code === 3 && row.staff_member_id !== null) {
        held.staffMemberIds.push(row.staff_member_id);
      }
      found.set(row.user_id, held);
    }
    return [...found].map(([userId, held]) => ({
      userId,
      roleCode: held.roleCode,
      staffMemberId: held.staffMemberIds[0] ?? null,
    }));
  }

  /** The Admins of one Institution, by name, a page at a time (INS-08). */
  async institutionAdmins(
    institutionId: string,
    limit: number,
    offset: number,
  ): Promise<{ rows: InstitutionAdmin[]; total: number }> {
    const matching = (eb: ExpressionBuilder<Database, 'role_assignments'>) =>
      eb.and([
        eb('role_assignments.role_code', '=', 3),
        eb('role_assignments.institution_id', '=', institutionId),
        eb('role_assignments.revoked_at', 'is', null),
      ]);
    const rows = await this.database.db
      .selectFrom('role_assignments')
      .innerJoin('users', 'users.id', 'role_assignments.user_id')
      .select([
        'role_assignments.staff_member_id',
        'role_assignments.created_at as granted_at',
        'users.id as user_id',
        'users.email',
        'users.first_name',
        'users.last_name',
      ])
      .where(matching)
      .orderBy(DISPLAY_NAME)
      .orderBy('role_assignments.id')
      .limit(limit)
      .offset(offset)
      .execute();
    const { total } = await this.database.db
      .selectFrom('role_assignments')
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .where(matching)
      .executeTakeFirstOrThrow();
    return {
      rows: rows.map((row) => ({
        staffMemberId: row.staff_member_id!,
        grantedAt: row.granted_at,
        person: {
          id: row.user_id,
          displayName: personName(row.first_name, row.last_name) ?? row.email,
        },
      })),
      total: Number(total),
    };
  }

  /**
   * The Institutions a Teacher / Staff member reaches in one Society: the home Institution of their active staff
   * record and the extra ones a Society Owner assigned (PRD 4, STF-10). Both come through definer functions, because
   * the caller's tenant is not narrowed to the person yet.
   */
  async staffInstitutionIds(
    userId: string,
    societyId: string,
    db: Db = this.database.db,
  ): Promise<string[]> {
    const { rows: homes } = await sql<{ home_institution_id: string }>`
      select home_institution_id from app_staff_roles(${userId}) where society_id = ${societyId}
    `.execute(db);
    const { rows: extras } = await sql<{ id: string }>`
      select i.id from app_staff_extra_institutions(${societyId}::uuid, ${userId}::uuid) as i(id)
    `.execute(db);
    return [
      ...new Set([...homes.map((row) => row.home_institution_id), ...extras.map((row) => row.id)]),
    ];
  }

  /** The people with an active Society Owner grant in a Society, by name. */
  async societyOwners(societyId: string): Promise<SocietyOwner[]> {
    const rows = await this.database.db
      .selectFrom('role_assignments as grant')
      .innerJoin('users', 'users.id', 'grant.user_id')
      .select([
        'users.id',
        'users.email',
        'users.first_name',
        'users.last_name',
        'users.account_status',
      ])
      .where('grant.role_code', '=', 2)
      .where('grant.society_id', '=', societyId)
      .where('grant.revoked_at', 'is', null)
      .orderBy('grant.seat_no')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      email: row.email,
      displayName: personName(row.first_name, row.last_name) ?? row.email,
      accountStatus: reportedStatus(row.account_status),
    }));
  }

  /**
   * The sign-in emails of a Society's Owners, those whose grant ended only with its deactivation included
   * (`deactivationReason`): whom a notice about the Society's data reaches.
   */
  async ownerEmails(
    societyId: string,
    deactivationReason: string,
    db: Db = this.database.db,
  ): Promise<string[]> {
    const rows = await db
      .selectFrom('role_assignments as grant')
      .innerJoin('users', 'users.id', 'grant.user_id')
      .select('users.email')
      .distinct()
      .where('grant.role_code', '=', 2)
      .where('grant.society_id', '=', societyId)
      .where((eb) =>
        eb.or([
          eb('grant.revoked_at', 'is', null),
          eb('grant.revoke_reason', '=', deactivationReason),
        ]),
      )
      .orderBy('users.email')
      .execute();
    return rows.map((row) => row.email);
  }

  /** The people with an active Super Admin grant, by name: whom a platform notice by email reaches. */
  async superAdmins(): Promise<AccountHolder[]> {
    const rows = await this.database.db
      .selectFrom('role_assignments as grant')
      .innerJoin('users', 'users.id', 'grant.user_id')
      .select([
        'users.id',
        'users.email',
        'users.first_name',
        'users.last_name',
        'users.account_status',
      ])
      .where('grant.role_code', '=', 1)
      .where('grant.revoked_at', 'is', null)
      .orderBy('users.id')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      email: row.email,
      displayName: personName(row.first_name, row.last_name) ?? row.email,
      accountStatus: reportedStatus(row.account_status),
    }));
  }

  /**
   * Every active Society Owner grant, a page at a time (PLT-11). `q` matches the
   * person's name or email, ignoring case.
   */
  async ownersPage(
    filter: { q?: string; societyId?: string },
    sort: readonly SortKey<OwnerSortField>[],
    limit: number,
    offset: number,
  ): Promise<{ rows: OwnerGrant[]; total: number }> {
    const matching = (eb: ExpressionBuilder<Database, 'role_assignments' | 'users'>) => {
      const conditions = [
        eb('role_assignments.role_code', '=', 2),
        eb('role_assignments.revoked_at', 'is', null),
      ];
      if (filter.societyId)
        conditions.push(eb('role_assignments.society_id', '=', filter.societyId));
      if (filter.q) {
        const pattern = containsPattern(filter.q);
        conditions.push(
          eb.or([
            eb('users.email', 'ilike', pattern),
            sql<boolean>`${DISPLAY_NAME} ilike ${pattern}`,
          ]),
        );
      }
      return eb.and(conditions);
    };
    const base = () =>
      this.database.db
        .selectFrom('role_assignments')
        .innerJoin('users', 'users.id', 'role_assignments.user_id')
        .where(matching);
    let query = base().select([
      'users.id',
      'users.email',
      'users.first_name',
      'users.last_name',
      'users.account_status',
      'users.blocked_at',
      'users.block_reason',
      'users.version',
      'role_assignments.society_id',
      'role_assignments.seat_no',
      'role_assignments.created_at as granted_at',
    ]);
    for (const key of sort) query = query.orderBy(OWNER_SORT_COLUMN[key.field], key.direction);
    const rows = await query.orderBy('role_assignments.id').limit(limit).offset(offset).execute();
    const { total } = await base()
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .executeTakeFirstOrThrow();
    return {
      rows: rows.map((row) => ({
        id: row.id,
        email: row.email,
        displayName: personName(row.first_name, row.last_name) ?? row.email,
        accountStatus: reportedStatus(row.account_status),
        firstName: row.first_name,
        lastName: row.last_name,
        blockedAt: row.blocked_at,
        blockReason: row.block_reason,
        version: row.version,
        societyId: row.society_id!,
        seatNo: row.seat_no!,
        grantedAt: row.granted_at,
      })),
      total,
    };
  }

  /**
   * An Institution was deactivated: the Institution Admin grants for it are
   * revoked. An Admin left with no other grant in the Society loses the role on
   * their next call (the per-request check asks for a grant in the Society); one
   * with another Institution keeps working there. Runs in the caller's
   * transaction. Returns how many grants ended.
   */
  async endAdminAccessInInstitution(
    tx: Tx,
    institutionId: string,
    by: string | null,
    reason: string,
    now: Date,
  ): Promise<number> {
    const grants = await tx
      .updateTable('role_assignments')
      .set({ revoked_at: now, revoked_by: by, revoke_reason: reason })
      .where('institution_id', '=', institutionId)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    return Number(grants.numUpdatedRows);
  }

  /**
   * A Society was deactivated: every grant in it is revoked, so none counts at
   * sign-in or in the context list, and every open session acting in it ends
   * with `admin_revoked`, whatever the role (API design 10.4b). Runs in the
   * caller's transaction, so the deactivation and its effect commit together.
   * The grants keep their revoke reason, so a later reactivation can restore them.
   */
  async endAccessInSociety(
    tx: Tx,
    societyId: string,
    by: string | null,
    reason: string,
    now: Date,
  ): Promise<{ grantsRevoked: number; sessionsEnded: number }> {
    const grants = await tx
      .updateTable('role_assignments')
      .set({ revoked_at: now, revoked_by: by, revoke_reason: reason })
      .where('society_id', '=', societyId)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    const sessions = await tx
      .updateTable('auth_sessions')
      .set({ ended_at: now, end_reason: SessionEndReason.AccessRevoked })
      .where('active_society_id', '=', societyId)
      .where('ended_at', 'is', null)
      .executeTakeFirst();
    return {
      grantsRevoked: Number(grants.numUpdatedRows),
      sessionsEnded: Number(sessions.numUpdatedRows),
    };
  }

  /**
   * A Society was reactivated: the grants `endAccessInSociety` revoked count again, so their
   * holders can sign in (API design 10.4b). Ended sessions stay ended. A grant at an Institution
   * that is not active stays revoked. Runs in the caller's transaction. Returns how many came back.
   */
  async restoreAccessInSociety(
    tx: Tx,
    societyId: string,
    reason: string,
    closedInstitutionIds: readonly string[],
  ): Promise<number> {
    let restore = tx
      .updateTable('role_assignments')
      .set({ revoked_at: null, revoked_by: null, revoke_reason: null })
      .where('society_id', '=', societyId)
      .where('revoke_reason', '=', reason);
    if (closedInstitutionIds.length > 0) {
      restore = restore.where((eb) =>
        eb.or([
          eb('institution_id', 'is', null),
          eb('institution_id', 'not in', closedInstitutionIds),
        ]),
      );
    }
    const restored = await restore.executeTakeFirst();
    return Number(restored.numUpdatedRows);
  }
}

/** The person's name as lists show it: first and last name, else the email. */
const DISPLAY_NAME = sql`coalesce(nullif(btrim(concat_ws(' ', users.first_name, users.last_name)), ''), users.email)`;

/** An Admin of an Institution: the staff record the access is tied to, and the person who holds it. */
export interface InstitutionAdmin {
  staffMemberId: string;
  grantedAt: Date;
  person: { id: string; displayName: string };
}

export type OwnerSortField = 'name' | 'email' | 'createdAt';
export const OWNER_SORT_FIELDS = ['name', 'email', 'createdAt'] as const;

const OWNER_SORT_COLUMN = {
  name: sql`lower(${DISPLAY_NAME})`,
  email: sql`users.email`,
  createdAt: sql`role_assignments.created_at`,
} as const;

/** One Owner seat, as PLT-11 lists it; the Society is named by its ID. */
export interface OwnerGrant extends SocietyOwner {
  /** What PLT-15 to PLT-17 and PLT-53 need to act on the person: their account's block state and version. */
  blockedAt: Date | null;
  blockReason: string | null;
  version: number;
  /** The two parts of the name as stored, for PLT-53's form. */
  firstName: string | null;
  lastName: string | null;
  societyId: string;
  seatNo: number;
  grantedAt: Date;
}

/** A person with an account, by name, as a notice by email needs them. */
export interface AccountHolder {
  id: string;
  email: string;
  displayName: string;
  accountStatus: number;
}

export type SocietyOwner = AccountHolder;
