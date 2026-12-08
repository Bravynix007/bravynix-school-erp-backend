import type { ChecklistItemRow, ChecklistRow, NoteRow } from './notes.repository.js';
import { progressOf } from './notes.rules.js';

/** One note as its author reads it (API design 9.10). */
export interface NoteResource {
  id: string;
  title: string | null;
  content: string;
  isPinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export function noteResource(row: NoteRow): NoteResource {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    isPinned: row.is_pinned,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export interface ChecklistItemResource {
  id: string;
  position: number;
  text: string;
  isDone: boolean;
  doneAt: string | null;
}

/** A checklist as a card; the items come with it when one checklist is read. */
export interface ChecklistResource {
  id: string;
  title: string;
  /** Derived from the items when read. */
  progress: { done: number; total: number; percent: number };
  /** 1 In Progress, 2 Completed. */
  status: number;
  createdAt: string;
  updatedAt: string;
  items?: ChecklistItemResource[];
}

export function itemResource(row: ChecklistItemRow): ChecklistItemResource {
  return {
    id: row.id,
    position: row.position,
    text: row.item_text,
    isDone: row.is_done,
    doneAt: row.done_at?.toISOString() ?? null,
  };
}

export function checklistResource(
  row: ChecklistRow,
  counts: { done: number; total: number },
  items?: readonly ChecklistItemRow[],
): ChecklistResource {
  const { status, ...progress } = progressOf(counts.done, counts.total);
  return {
    id: row.id,
    title: row.title,
    progress,
    status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    ...(items ? { items: items.map(itemResource) } : {}),
  };
}
