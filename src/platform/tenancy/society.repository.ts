import { Injectable } from '@nestjs/common';
import {
  sql,
  type Expression,
  type ExpressionBuilder,
  type Insertable,
  type Selectable,
  type Updateable,
  type SqlBool,
} from 'kysely';
import { containsPattern, type SortKey } from '../../common/pagination/pagination.js';
import { BlockSection } from '../../common/auth/block-section.js';
import type { Database, Tx } from '../database/index.js';
import { institutionHasBlock, societyHasBlock } from './block-columns.js';
import { DeletionStatus } from './record-rules.js';
import type { InstitutionsTable, SocietiesTable } from './tenancy.tables.js';

export type SocietyRow = Selectable<SocietiesTable> & {
  /** Active Institutions, derived. */
  institution_count: number;
  /** The Owners of the Society are blocked (section `owners`), derived. */
  owners_blocked: boolean;
};

export type NewSociety = Insertable<SocietiesTable>;

export type SocietyChanges = Updateable<SocietiesTable>;

export interface SocietyFilter {
  q?: string;
  statuses?: readonly number[];
  /** The Owners blocked, or not. */
  blocked?: boolean;
  /** Only the tombstones of deleted Societies; they are left out otherwise. */
  deleted?: boolean;
}

export type SocietySortField = 'name' | 'code' | 'createdAt';

export type SocietyInstitution = Pick<
  Selectable<InstitutionsTable>,
  'id' | 'code' | 'name' | 'status'
> & {
  staff_blocked: boolean;
  students_blocked: boolean;
};

const SORT_COLUMN = {
  name: sql`lower(name)`,
  code: sql`lower(code)`,
  createdAt: sql`created_at`,
} as const;

/** Queries on `societies`; every one runs in the caller's transaction, under row-level security. */
@Injectable()
export class SocietyRepository {
  private selectSociety(tx: Tx) {
    return tx
      .selectFrom('societies')
      .selectAll('societies')
      .select((eb) =>
        eb
          .selectFrom('institutions')
          .select((inner) => inner.fn.countAll<number>().as('count'))
          .whereRef('institutions.society_id', '=', 'societies.id')
          .where('institutions.status', '=', 1)
          .as('institution_count'),
      )
      .select(societyHasBlock(BlockSection.Owners).as('owners_blocked'));
  }

  private matching(filter: SocietyFilter) {
    return (eb: ExpressionBuilder<Database, 'societies'>) => {
      const conditions: Expression<SqlBool>[] = [
        eb('deletion_status', filter.deleted ? '=' : '<>', DeletionStatus.Deleted),
      ];
      if (filter.q) {
        const pattern = containsPattern(filter.q);
        conditions.push(eb.or([eb('name', 'ilike', pattern), eb('code', 'ilike', pattern)]));
      }
      if (filter.statuses?.length) conditions.push(eb('status', 'in', filter.statuses));
      if (filter.blocked !== undefined) {
        const owners = societyHasBlock(BlockSection.Owners);
        conditions.push(filter.blocked ? owners : sql<boolean>`not ${owners}`);
      }
      return eb.and(conditions);
    };
  }

  async page(
    tx: Tx,
    filter: SocietyFilter,
    sort: readonly SortKey<SocietySortField>[],
    limit: number,
    offset: number,
  ): Promise<{ rows: SocietyRow[]; total: number }> {
    let query = this.selectSociety(tx).where(this.matching(filter));
    for (const key of sort) query = query.orderBy(SORT_COLUMN[key.field], key.direction);
    const rows = await query.orderBy('id').limit(limit).offset(offset).execute();
    const { total } = await tx
      .selectFrom('societies')
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .where(this.matching(filter))
      .executeTakeFirstOrThrow();
    return { rows: rows as SocietyRow[], total };
  }

  /**
   * `undefined` when there is no such Society, or only its tombstone is left. `lock` holds the row until the
   * transaction ends.
   */
  async find(tx: Tx, id: string, lock = false): Promise<SocietyRow | undefined> {
    let query = this.selectSociety(tx)
      .where('id', '=', id)
      .where('deletion_status', '<>', DeletionStatus.Deleted);
    if (lock) query = query.forUpdate();
    return (await query.executeTakeFirst()) as SocietyRow | undefined;
  }

  /** As `find`, the tombstone of a deleted Society included (PLT-04 and the deletion's own status). */
  async findAny(tx: Tx, id: string): Promise<SocietyRow | undefined> {
    return (await this.selectSociety(tx).where('id', '=', id).executeTakeFirst()) as
      SocietyRow | undefined;
  }

  /** The code and name of these Societies, by ID. */
  async refs(
    tx: Tx,
    ids: readonly string[],
  ): Promise<Map<string, { id: string; code: string; name: string; status: number }>> {
    if (ids.length === 0) return new Map();
    const rows = await tx
      .selectFrom('societies')
      .select(['id', 'code', 'name', 'status'])
      .where('id', 'in', ids)
      .execute();
    return new Map(rows.map((row) => [row.id, row]));
  }

  /** How many Societies are active. */
  async countActive(tx: Tx): Promise<number> {
    const { total } = await tx
      .selectFrom('societies')
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .where('status', '=', 1)
      .executeTakeFirstOrThrow();
    return Number(total);
  }

  /** Every active Society, oldest first, with the IDs of its active Institutions. */
  async activeWithInstitutions(tx: Tx): Promise<{ societyId: string; institutionIds: string[] }[]> {
    const rows = await tx
      .selectFrom('societies')
      .leftJoin('institutions', (join) =>
        join
          .onRef('institutions.society_id', '=', 'societies.id')
          .on('institutions.status', '=', 1),
      )
      .select(['societies.id as society_id', 'institutions.id as institution_id'])
      .where('societies.status', '=', 1)
      .orderBy('societies.id')
      .orderBy('institutions.id')
      .execute();
    const bySociety = new Map<string, string[]>();
    for (const row of rows) {
      const ids = bySociety.get(row.society_id) ?? [];
      if (row.institution_id !== null) ids.push(row.institution_id);
      bySociety.set(row.society_id, ids);
    }
    return [...bySociety].map(([societyId, institutionIds]) => ({ societyId, institutionIds }));
  }

  async insert(tx: Tx, values: NewSociety): Promise<void> {
    await tx.insertInto('societies').values(values).execute();
  }

  async update(tx: Tx, id: string, changes: SocietyChanges): Promise<void> {
    await tx.updateTable('societies').set(changes).where('id', '=', id).execute();
  }

  /** The active Institutions of these Societies: the ones a Society's totals count (API design 10.4n). */
  async activeInstitutions(
    tx: Tx,
    societyIds: readonly string[],
  ): Promise<{ id: string; society_id: string }[]> {
    if (societyIds.length === 0) return [];
    return tx
      .selectFrom('institutions')
      .select(['id', 'society_id'])
      .where('society_id', 'in', societyIds)
      .where('status', '=', 1)
      .execute();
  }

  async institutions(tx: Tx, societyId: string): Promise<SocietyInstitution[]> {
    const rows = await tx
      .selectFrom('institutions')
      .select([
        'id',
        'code',
        'name',
        'status',
        institutionHasBlock(BlockSection.Staff).as('staff_blocked'),
        institutionHasBlock(BlockSection.Students).as('students_blocked'),
      ])
      .where('society_id', '=', societyId)
      .orderBy(sql`lower(name)`)
      .orderBy('id')
      .execute();
    return rows;
  }
}
