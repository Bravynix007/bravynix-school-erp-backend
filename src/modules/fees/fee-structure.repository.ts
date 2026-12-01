import { Injectable } from '@nestjs/common';
import { sql, type Insertable, type Selectable, type Updateable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type {
  FeeStructureCategoriesTable,
  FeeStructureInstalmentsTable,
  FeeStructuresTable,
} from './fees.tables.js';

export type FeeStructureRow = Selectable<FeeStructuresTable>;
export type NewFeeStructure = Insertable<FeeStructuresTable>;
export type FeeStructureChanges = Updateable<FeeStructuresTable>;
export type CategoryRow = Selectable<FeeStructureCategoriesTable>;
export type NewCategory = Insertable<FeeStructureCategoriesTable>;
export type CategoryChanges = Updateable<FeeStructureCategoriesTable>;
export type PlanRow = Selectable<FeeStructureInstalmentsTable>;
export type NewPlanRow = Insertable<FeeStructureInstalmentsTable>;

/** Queries on the fee structures, their categories and their instalment plans, in the caller's transaction. */
@Injectable()
export class FeeStructureRepository {
  /** One structure; `lock` holds it for the change (a lock taken before any account it bills, DDD 13.1). */
  find(tx: Tx, id: string, lock = false): Promise<FeeStructureRow | undefined> {
    const query = tx.selectFrom('fee_structures').selectAll().where('id', '=', id);
    return (lock ? query.forUpdate() : query).executeTakeFirst();
  }

  /**
   * Holds a structure for a change to it or to an account under it, in the lock order of DDD 13.1: the class, then the
   * class structure when this is a section's (the order `FeeAccounts.place` and FEE-02 take them in), then the
   * structure itself, read again under the lock. `undefined` when it is gone or deactivated.
   */
  async hold(tx: Tx, seen: FeeStructureRow): Promise<FeeStructureRow | undefined> {
    await this.lockClass(tx, seen.institution_id, seen.academic_year_id, seen.class_id);
    if (seen.section_id !== null) {
      await this.classStructure(tx, seen.academic_year_id, seen.class_id, true);
    }
    const row = await this.find(tx, seen.id, true);
    return row?.status === 1 ? row : undefined;
  }

  /** The active structure of the whole class in the year, if it has one. */
  classStructure(
    tx: Tx,
    academicYearId: string,
    classId: string,
    lock = false,
  ): Promise<FeeStructureRow | undefined> {
    const query = tx
      .selectFrom('fee_structures')
      .selectAll()
      .where('academic_year_id', '=', academicYearId)
      .where('class_id', '=', classId)
      .where('section_id', 'is', null)
      .where('status', '=', 1);
    return (lock ? query.forUpdate() : query).executeTakeFirst();
  }

  /** The active structure of the section in the year, if it has one. */
  sectionStructure(
    tx: Tx,
    academicYearId: string,
    sectionId: string,
  ): Promise<FeeStructureRow | undefined> {
    return tx
      .selectFrom('fee_structures')
      .selectAll()
      .where('academic_year_id', '=', academicYearId)
      .where('section_id', '=', sectionId)
      .where('status', '=', 1)
      .executeTakeFirst();
  }

  /** The sections of the class that have a structure of their own in the year. */
  async sectionsWithStructure(
    tx: Tx,
    academicYearId: string,
    classId: string,
  ): Promise<ReadonlySet<string>> {
    const rows = await tx
      .selectFrom('fee_structures')
      .select('section_id')
      .where('academic_year_id', '=', academicYearId)
      .where('class_id', '=', classId)
      .where('section_id', 'is not', null)
      .where('status', '=', 1)
      .execute();
    return new Set(rows.map((row) => row.section_id!));
  }

  /**
   * Holds the fees of one class in one year against anyone else changing who is billed there: a transaction lock on
   * the Institution, the year and the class, taken first by every operation that adds a structure or a student to the
   * class (the lock order of DDD 13.1: class, structure, accounts, counter).
   */
  async lockClass(
    tx: Tx,
    institutionId: string,
    academicYearId: string,
    classId: string,
  ): Promise<void> {
    await sql`
      select pg_advisory_xact_lock(hashtextextended(${`fees:${institutionId}:${academicYearId}:${classId}`}, 0))
    `.execute(tx);
  }

  insert(tx: Tx, values: NewFeeStructure): Promise<FeeStructureRow> {
    return tx.insertInto('fee_structures').values(values).returningAll().executeTakeFirstOrThrow();
  }

  update(tx: Tx, id: string, changes: FeeStructureChanges): Promise<FeeStructureRow> {
    return tx
      .updateTable('fee_structures')
      .set(changes)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  /** The active categories, in the order the admin set them. */
  categories(tx: Tx, feeStructureId: string): Promise<CategoryRow[]> {
    return tx
      .selectFrom('fee_structure_categories')
      .selectAll()
      .where('fee_structure_id', '=', feeStructureId)
      .where('status', '=', 1)
      .orderBy('display_order')
      .orderBy('id')
      .execute();
  }

  updateCategory(tx: Tx, id: string, changes: CategoryChanges): Promise<CategoryRow> {
    return tx
      .updateTable('fee_structure_categories')
      .set(changes)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  insertCategories(tx: Tx, rows: NewCategory[]): Promise<CategoryRow[]> {
    return tx.insertInto('fee_structure_categories').values(rows).returningAll().execute();
  }

  instalments(tx: Tx, feeStructureId: string): Promise<PlanRow[]> {
    return tx
      .selectFrom('fee_structure_instalments')
      .selectAll()
      .where('fee_structure_id', '=', feeStructureId)
      .orderBy('instalment_no')
      .execute();
  }

  insertInstalments(tx: Tx, rows: NewPlanRow[]): Promise<PlanRow[]> {
    return tx.insertInto('fee_structure_instalments').values(rows).returningAll().execute();
  }

  /** Replaces the whole plan: the instalment dates are edited as a set. */
  async replacePlan(tx: Tx, feeStructureId: string, rows: NewPlanRow[]): Promise<PlanRow[]> {
    await tx
      .deleteFrom('fee_structure_instalments')
      .where('fee_structure_id', '=', feeStructureId)
      .execute();
    return this.insertInstalments(tx, rows);
  }
}
