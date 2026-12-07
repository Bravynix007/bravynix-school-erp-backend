import type { ColumnType, Generated } from 'kysely';

/** A business module adds its tables to `Database` here, so the platform layer never imports a module (SDD 9.3 rule 2). */
declare module '../../platform/database/schema.js' {
  interface Database {
    personal_notes: PersonalNotesTable;
    checklists: ChecklistsTable;
    checklist_items: ChecklistItemsTable;
  }
}

/** Kysely type of `personal_notes` (DDD 9.8): a note only its author can read. */
export interface PersonalNotesTable {
  id: string;
  created_at: ColumnType<Date, Date | undefined, never>;
  updated_at: ColumnType<Date, Date | undefined, Date>;
  user_id: string;
  title: string | null;
  content: string;
  is_pinned: Generated<boolean>;
}

/** Kysely type of `checklists` (DDD 9.8): a titled list only its author can read. */
export interface ChecklistsTable {
  id: string;
  created_at: ColumnType<Date, Date | undefined, never>;
  updated_at: ColumnType<Date, Date | undefined, Date>;
  user_id: string;
  title: string;
}

/** Kysely type of `checklist_items` (DDD 9.8): a line of a checklist; done when `done_at` is set. */
export interface ChecklistItemsTable {
  id: string;
  created_at: ColumnType<Date, Date | undefined, never>;
  updated_at: ColumnType<Date, Date | undefined, Date>;
  checklist_id: string;
  position: number;
  item_text: string;
  is_done: Generated<boolean>;
  done_at: Date | null;
}
