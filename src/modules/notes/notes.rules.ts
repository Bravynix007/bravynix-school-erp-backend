/** What a person may keep (DDD 9.8). */
export const MAX_NOTE_CONTENT = 10_000;
export const MAX_NOTE_TITLE = 255;
export const MAX_CHECKLIST_TITLE = 150;
export const MAX_ITEM_TEXT = 500;
/** A checklist holds this many items at most, so one card stays a card. */
export const MAX_CHECKLIST_ITEMS = 100;

/** 1 In Progress, 2 Completed (PRD 7.10). */
export const ChecklistStatus = { InProgress: 1, Completed: 2 } as const;

export interface ChecklistProgress {
  done: number;
  total: number;
  /** Ticked items over all items, rounded; 0 for a checklist with no items. */
  percent: number;
  status: number;
}

/** Progress and status of a checklist, worked out from its items when read (DDD 12.1): Completed at 100%. */
export function progressOf(done: number, total: number): ChecklistProgress {
  const percent = total === 0 ? 0 : Math.round((done * 100) / total);
  return {
    done,
    total,
    percent,
    status: total > 0 && done === total ? ChecklistStatus.Completed : ChecklistStatus.InProgress,
  };
}
