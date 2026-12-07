import { Injectable } from '@nestjs/common';
import { sql, type Selectable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { ChecklistItemsTable, ChecklistsTable, PersonalNotesTable } from './notes.tables.js';

export type NoteRow = Selectable<PersonalNotesTable>;
export type ChecklistRow = Selectable<ChecklistsTable>;
export type ChecklistItemRow = Selectable<ChecklistItemsTable>;
export type ChecklistWithCounts = ChecklistRow & { done: number; total: number };

export interface NotePatch {
  title?: string | null;
  content?: string;
  is_pinned?: boolean;
}

/**
 * Personal notes, read and written in the caller's transaction. Row-level security shows a person only their own
 * rows, so a note that is not theirs is simply not found.
 */
@Injectable()
export class NoteRepository {
  /** Pinned first, then the one changed last. */
  list(tx: Tx): Promise<NoteRow[]> {
    return tx
      .selectFrom('personal_notes')
      .selectAll()
      .orderBy('is_pinned', 'desc')
      .orderBy('updated_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
  }

  async insert(
    tx: Tx,
    row: { id: string; userId: string; title: string | null; content: string; isPinned: boolean },
    now: Date,
  ): Promise<NoteRow> {
    return tx
      .insertInto('personal_notes')
      .values({
        id: row.id,
        user_id: row.userId,
        title: row.title,
        content: row.content,
        is_pinned: row.isPinned,
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  find(tx: Tx, id: string): Promise<NoteRow | undefined> {
    return tx.selectFrom('personal_notes').selectAll().where('id', '=', id).executeTakeFirst();
  }

  update(tx: Tx, id: string, patch: NotePatch, now: Date): Promise<NoteRow | undefined> {
    return tx
      .updateTable('personal_notes')
      .set({ ...patch, updated_at: now })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
  }

  async delete(tx: Tx, id: string): Promise<boolean> {
    const deleted = await tx
      .deleteFrom('personal_notes')
      .where('id', '=', id)
      .returning('id')
      .executeTakeFirst();
    return deleted !== undefined;
  }
}

/** Personal checklists and their items, in the caller's transaction, under row-level security on the person. */
@Injectable()
export class ChecklistRepository {
  /** Every checklist with how many items it has and how many are ticked, the one changed last first. */
  async list(tx: Tx): Promise<ChecklistWithCounts[]> {
    const rows = await tx
      .selectFrom('checklists as c')
      .leftJoin('checklist_items as i', 'i.checklist_id', 'c.id')
      .selectAll('c')
      .select([
        sql<string>`count(i.id)`.as('total'),
        sql<string>`count(i.id) filter (where i.is_done)`.as('done'),
      ])
      .groupBy('c.id')
      .orderBy('c.updated_at', 'desc')
      .orderBy('c.id', 'desc')
      .execute();
    return rows.map((row) => ({ ...row, total: Number(row.total), done: Number(row.done) }));
  }

  /** One checklist; `lock` holds it until the transaction ends, so two writes to its items follow each other. */
  find(tx: Tx, id: string, lock = false): Promise<ChecklistRow | undefined> {
    const query = tx.selectFrom('checklists').selectAll().where('id', '=', id);
    return (lock ? query.forUpdate() : query).executeTakeFirst();
  }

  items(tx: Tx, checklistId: string): Promise<ChecklistItemRow[]> {
    return tx
      .selectFrom('checklist_items')
      .selectAll()
      .where('checklist_id', '=', checklistId)
      .orderBy('position')
      .orderBy('id')
      .execute();
  }

  async insert(
    tx: Tx,
    row: { id: string; userId: string; title: string },
    items: { id: string; text: string }[],
    now: Date,
  ): Promise<void> {
    await tx
      .insertInto('checklists')
      .values({
        id: row.id,
        user_id: row.userId,
        title: row.title,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await this.insertItems(tx, row.id, items, 1, now);
  }

  async insertItems(
    tx: Tx,
    checklistId: string,
    items: { id: string; text: string }[],
    firstPosition: number,
    now: Date,
  ): Promise<void> {
    if (items.length === 0) return;
    await tx
      .insertInto('checklist_items')
      .values(
        items.map((item, index) => ({
          id: item.id,
          checklist_id: checklistId,
          position: firstPosition + index,
          item_text: item.text,
          created_at: now,
          updated_at: now,
        })),
      )
      .execute();
  }

  /**
   * The position after the last item, and how many there are. Positions are the highest plus one and never
   * renumbered, so they may grow past the count when items are removed (a smallint column allows about 32,000 adds).
   */
  async tail(tx: Tx, checklistId: string): Promise<{ next: number; count: number }> {
    const row = await tx
      .selectFrom('checklist_items')
      .select([
        sql<number>`coalesce(max(position), 0) + 1`.as('next'),
        sql<string>`count(*)`.as('count'),
      ])
      .where('checklist_id', '=', checklistId)
      .executeTakeFirstOrThrow();
    return { next: Number(row.next), count: Number(row.count) };
  }

  /** Marks the checklist as changed now, for the order of the list. */
  async touch(tx: Tx, id: string, now: Date, title?: string): Promise<void> {
    await tx
      .updateTable('checklists')
      .set({ updated_at: now, ...(title === undefined ? {} : { title }) })
      .where('id', '=', id)
      .execute();
  }

  async delete(tx: Tx, id: string): Promise<boolean> {
    const deleted = await tx
      .deleteFrom('checklists')
      .where('id', '=', id)
      .returning('id')
      .executeTakeFirst();
    return deleted !== undefined;
  }

  async updateItem(
    tx: Tx,
    checklistId: string,
    itemId: string,
    patch: { text?: string; isDone?: boolean },
    now: Date,
  ): Promise<boolean> {
    const updated = await tx
      .updateTable('checklist_items')
      .set({
        updated_at: now,
        ...(patch.text === undefined ? {} : { item_text: patch.text }),
        ...(patch.isDone === undefined
          ? {}
          : { is_done: patch.isDone, done_at: patch.isDone ? now : null }),
      })
      .where('id', '=', itemId)
      .where('checklist_id', '=', checklistId)
      .returning('id')
      .executeTakeFirst();
    return updated !== undefined;
  }

  async deleteItem(tx: Tx, checklistId: string, itemId: string): Promise<boolean> {
    const deleted = await tx
      .deleteFrom('checklist_items')
      .where('id', '=', itemId)
      .where('checklist_id', '=', checklistId)
      .returning('id')
      .executeTakeFirst();
    return deleted !== undefined;
  }

  /** Ticks the items not yet done; answers whether there were any. */
  async markAllDone(tx: Tx, checklistId: string, now: Date): Promise<boolean> {
    const done = await tx
      .updateTable('checklist_items')
      .set({ is_done: true, done_at: now, updated_at: now })
      .where('checklist_id', '=', checklistId)
      .where('is_done', '=', false)
      .returning('id')
      .execute();
    return done.length > 0;
  }
}
