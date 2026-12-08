import { Injectable } from '@nestjs/common';
import {
  sql,
  type ExpressionBuilder,
  type Insertable,
  type Selectable,
  type Updateable,
} from 'kysely';
import { BlockSection } from '../../common/auth/block-section.js';
import { containsPattern, type SortKey } from '../../common/pagination/pagination.js';
import type { Database, Tx } from '../../platform/database/index.js';
import { sectionBlocked } from './section-blocks.js';
import type { StaffSortField } from './staff.dto.js';
import type {
  StaffEducationsTable,
  StaffEmergencyContactsTable,
  StaffInstitutionsTable,
  StaffMembersTable,
  StaffSubjectsTable,
} from './people.tables.js';

export type StaffRow = Selectable<StaffMembersTable>;
export type NewStaff = Insertable<StaffMembersTable>;
export type StaffChanges = Updateable<StaffMembersTable>;
export type EducationRow = Selectable<StaffEducationsTable>;
export type NewEducation = Insertable<StaffEducationsTable>;
export type EmergencyContactRow = Selectable<StaffEmergencyContactsTable>;
export type NewEmergencyContact = Insertable<StaffEmergencyContactsTable>;
export type NewStaffInstitution = Insertable<StaffInstitutionsTable>;
export type NewStaffSubject = Insertable<StaffSubjectsTable>;

/** What STF-01 asks for: only staff whose home Institution is one of `institutionIds`. */
export interface StaffFilter {
  q?: string;
  institutionIds: readonly string[];
  statuses: readonly number[];
  designationId?: string;
  classCategoryId?: string;
  /** Only the staff whose access is blocked (`true`) or not (`false`). */
  blocked?: boolean;
  /** Only the staff who can teach this subject. */
  subjectId?: string;
}

/** A staff member's name. */
export interface StaffName {
  id: string;
  first_name: string;
  last_name: string | null;
}

/** The staff member's name as lists order it: first and last name, ignoring letter case. */
export const STAFF_NAME = sql`lower(concat_ws(' ', staff_members.first_name, staff_members.last_name))`;
const SORT_COLUMN = {
  name: STAFF_NAME,
  employeeCode: sql`lower(staff_members.employee_code)`,
  joiningDate: sql`staff_members.joining_date`,
  createdAt: sql`staff_members.created_at`,
} as const;

/** Queries on the staff tables; every one runs in the caller's transaction, under row-level security. */
@Injectable()
export class StaffRepository {
  async find(tx: Tx, id: string, lock = false): Promise<StaffRow | undefined> {
    const query = tx.selectFrom('staff_members').selectAll().where('id', '=', id);
    return (lock ? query.forUpdate() : query).executeTakeFirst();
  }

  private matching(filter: StaffFilter) {
    return (eb: ExpressionBuilder<Database, 'staff_members'>) => {
      const conditions = [
        eb('staff_members.home_institution_id', 'in', filter.institutionIds),
        eb('staff_members.status', 'in', filter.statuses),
      ];
      if (filter.q) {
        const pattern = containsPattern(filter.q);
        conditions.push(
          eb.or([
            sql<boolean>`concat_ws(' ', staff_members.first_name, staff_members.last_name) ilike ${pattern}`,
            eb('staff_members.employee_code', 'ilike', pattern),
          ]),
        );
      }
      if (filter.designationId) {
        conditions.push(eb('staff_members.designation_id', '=', filter.designationId));
      }
      if (filter.classCategoryId) {
        conditions.push(eb('staff_members.class_category_id', '=', filter.classCategoryId));
      }
      if (filter.blocked !== undefined) {
        conditions.push(
          eb('staff_members.access_blocked_at', filter.blocked ? 'is not' : 'is', null),
        );
      }
      if (filter.subjectId) {
        conditions.push(
          eb.exists(
            eb
              .selectFrom('staff_subjects')
              .select('staff_subjects.staff_member_id')
              .whereRef('staff_subjects.staff_member_id', '=', 'staff_members.id')
              .where('staff_subjects.subject_id', '=', filter.subjectId),
          ),
        );
      }
      return eb.and(conditions);
    };
  }

  /** One page of STF-01, with the total. No Institution to look in is no rows. */
  async page(
    tx: Tx,
    filter: StaffFilter,
    sort: readonly SortKey<StaffSortField>[],
    limit: number,
    offset: number,
  ): Promise<{ rows: StaffRow[]; total: number }> {
    if (filter.institutionIds.length === 0 || filter.statuses.length === 0) {
      return { rows: [], total: 0 };
    }
    let query = tx.selectFrom('staff_members').selectAll().where(this.matching(filter));
    // A member without an Employee ID or joining date sorts last in either direction.
    for (const key of sort) {
      query = query.orderBy(SORT_COLUMN[key.field], (order) =>
        key.direction === 'asc' ? order.asc().nullsLast() : order.desc().nullsLast(),
      );
    }
    const rows = await query.orderBy('staff_members.id').limit(limit).offset(offset).execute();
    const { total } = await tx
      .selectFrom('staff_members')
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .where(this.matching(filter))
      .executeTakeFirstOrThrow();
    return { rows, total: Number(total) };
  }

  /** Does this person have an active record in the Society? */
  async hasActiveRecord(tx: Tx, userId: string, societyId: string): Promise<boolean> {
    const row = await tx
      .selectFrom('staff_members')
      .select('id')
      .where('user_id', '=', userId)
      .where('society_id', '=', societyId)
      .where('status', '=', 1)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** Is the file the photo of this person's own active record? */
  async isOwnPhoto(tx: Tx, fileId: string, userId: string): Promise<boolean> {
    const row = await tx
      .selectFrom('staff_members')
      .select('id')
      .where('photo_file_id', '=', fileId)
      .where('user_id', '=', userId)
      .where('status', '=', 1)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** The home Institutions of the active records in the caller's Society, each once. */
  async activeHomeIds(tx: Tx): Promise<string[]> {
    const rows = await tx
      .selectFrom('staff_members')
      .select('home_institution_id')
      .distinct()
      .where('status', '=', 1)
      .execute();
    return rows.map((row) => row.home_institution_id);
  }

  /** Of these staff records, the ones whose access is blocked one by one (STF-06). */
  async blockedIds(tx: Tx, staffMemberIds: readonly string[]): Promise<Set<string>> {
    if (staffMemberIds.length === 0) return new Set();
    const rows = await tx
      .selectFrom('staff_members')
      .select('id')
      .where('id', 'in', staffMemberIds)
      .where('access_blocked_at', 'is not', null)
      .execute();
    return new Set(rows.map((row) => row.id));
  }

  /**
   * The people with an active staff record, each once: those who work at one Institution (as their home or as an extra
   * one), or in the whole Society for no Institution. Read under the caller's row-level security. With
   * `reachableOnly` (one Institution only) it leaves out people blocked one by one, and everyone while the
   * Institution's staff section is blocked.
   */
  async activeUserIds(
    tx: Tx,
    institutionId: string | null,
    reachableOnly = false,
  ): Promise<string[]> {
    if (reachableOnly) {
      // The Institution's staff section is asked once: it is the same answer for every person.
      if (institutionId === null)
        throw new Error('Only the people of one Institution can be reached');
      if (await sectionBlocked(tx, { institutionId }, BlockSection.Staff)) return [];
    }
    const rows = await tx
      .selectFrom('staff_members')
      .select('user_id')
      .distinct()
      .where('status', '=', 1)
      .$if(reachableOnly, (query) => query.where('access_blocked_at', 'is', null))
      .$if(institutionId !== null, (query) =>
        query.where((eb) =>
          eb.or([
            eb('home_institution_id', '=', institutionId),
            eb(
              'id',
              'in',
              eb
                .selectFrom('staff_institutions')
                .select('staff_member_id')
                .where('institution_id', '=', institutionId),
            ),
          ]),
        ),
      )
      .execute();
    return rows.map((row) => row.user_id);
  }

  /** The people behind these active staff records, each once. Read under the caller's row-level security. */
  async userIdsOf(tx: Tx, staffMemberIds: readonly string[]): Promise<string[]> {
    if (staffMemberIds.length === 0) return [];
    const rows = await tx
      .selectFrom('staff_members')
      .select('user_id')
      .distinct()
      .where('id', 'in', staffMemberIds)
      .where('status', '=', 1)
      .execute();
    return rows.map((row) => row.user_id);
  }

  /** The active staff record of this person in the caller's Society: a person holds at most one. */
  activeOfUser(tx: Tx, userId: string): Promise<StaffRow | undefined> {
    return tx
      .selectFrom('staff_members')
      .selectAll()
      .where('user_id', '=', userId)
      .where('status', '=', 1)
      .executeTakeFirst();
  }

  /** The first and last names of these staff records, by ID, as the caller's scope shows them. */
  async namesOf(tx: Tx, ids: readonly string[]): Promise<Map<string, StaffName>> {
    if (ids.length === 0) return new Map();
    const rows = await tx
      .selectFrom('staff_members')
      .select(['id', 'first_name', 'last_name'])
      .where('id', 'in', ids)
      .execute();
    return new Map(rows.map((row) => [row.id, row]));
  }

  /**
   * The names, and only the names, of these teachers of a parent's child's Institution (`app_staff_names`): a parent
   * has no right to read a staff record.
   */
  async namesForParent(tx: Tx, ids: readonly string[]): Promise<Map<string, StaffName>> {
    if (ids.length === 0) return new Map();
    const { rows } = await sql<{ id: string; first_name: string; last_name: string | null }>`
      select id, first_name, last_name from app_staff_names(${ids}::uuid[])
    `.execute(tx);
    return new Map(rows.map((row) => [row.id, row]));
  }

  insert(tx: Tx, values: NewStaff): Promise<StaffRow> {
    return tx.insertInto('staff_members').values(values).returningAll().executeTakeFirstOrThrow();
  }

  update(tx: Tx, id: string, changes: StaffChanges): Promise<StaffRow> {
    return tx
      .updateTable('staff_members')
      .set(changes)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  educations(tx: Tx, staffId: string): Promise<EducationRow[]> {
    return tx
      .selectFrom('staff_educations')
      .selectAll()
      .where('staff_member_id', '=', staffId)
      .orderBy('year_of_passing', (order) => order.desc().nullsLast())
      .orderBy('degree')
      .orderBy('id')
      .execute();
  }

  emergencyContacts(tx: Tx, staffId: string): Promise<EmergencyContactRow[]> {
    return tx
      .selectFrom('staff_emergency_contacts')
      .selectAll()
      .where('staff_member_id', '=', staffId)
      .orderBy('is_primary', 'desc')
      .orderBy('contact_name')
      .orderBy('id')
      .execute();
  }

  /** The lists are replaced whole: the old rows go, the new ones are written. */
  async replaceEducations(tx: Tx, staffId: string, rows: NewEducation[]): Promise<void> {
    await tx.deleteFrom('staff_educations').where('staff_member_id', '=', staffId).execute();
    if (rows.length > 0) await tx.insertInto('staff_educations').values(rows).execute();
  }

  async replaceEmergencyContacts(
    tx: Tx,
    staffId: string,
    rows: NewEmergencyContact[],
  ): Promise<void> {
    await tx
      .deleteFrom('staff_emergency_contacts')
      .where('staff_member_id', '=', staffId)
      .execute();
    if (rows.length > 0) await tx.insertInto('staff_emergency_contacts').values(rows).execute();
  }

  /** The subjects a staff member can teach, as IDs. */
  async subjectIds(tx: Tx, staffId: string): Promise<string[]> {
    const rows = await tx
      .selectFrom('staff_subjects')
      .select('subject_id')
      .where('staff_member_id', '=', staffId)
      .orderBy('subject_id')
      .execute();
    return rows.map((row) => row.subject_id);
  }

  /** The extra Institutions of a staff member, as IDs. */
  async institutionIds(tx: Tx, staffId: string): Promise<string[]> {
    const rows = await tx
      .selectFrom('staff_institutions')
      .select('institution_id')
      .where('staff_member_id', '=', staffId)
      .orderBy('institution_id')
      .execute();
    return rows.map((row) => row.institution_id);
  }

  async replaceSubjects(tx: Tx, staffId: string, rows: NewStaffSubject[]): Promise<void> {
    await tx.deleteFrom('staff_subjects').where('staff_member_id', '=', staffId).execute();
    if (rows.length > 0) await tx.insertInto('staff_subjects').values(rows).execute();
  }

  async replaceInstitutions(tx: Tx, staffId: string, rows: NewStaffInstitution[]): Promise<void> {
    await tx.deleteFrom('staff_institutions').where('staff_member_id', '=', staffId).execute();
    if (rows.length > 0) await tx.insertInto('staff_institutions').values(rows).execute();
  }
}
