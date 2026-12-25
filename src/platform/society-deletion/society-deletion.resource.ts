import type { PersonRef } from '../identity/index.js';
import type { DeletionRow } from '../tenancy/index.js';
import { DeletionStatus } from '../tenancy/index.js';
import { PURGE_STEPS, type PurgeStep } from './society-deletion.rules.js';
import type { InstitutionContents, KeptReason } from './society-deletion.repository.js';

/** PLT-61: what a deletion would remove. */
export interface DeletionPreview {
  institutions: (InstitutionContents & {
    id: string;
    name: string;
    code: string;
    latestExport: { id: string; finishedAt: string } | null;
  })[];
  peopleRemoved: number;
  peopleKept: { id: string; displayName: string; reason: KeptReason }[];
}

/** PLT-64: where a Society's deletion stands. */
export interface DeletionStatusResource {
  deletionStatus: number;
  deletionDueAt: string | null;
  scheduledBy: { id: string; displayName: string } | null;
  scheduledAt: string | null;
  startedAt: string | null;
  deletedAt: string | null;
  /** While it runs and after: `step` is the one in hand, `null` once all are done. */
  progress: { step: PurgeStep | null; stepsDone: number; stepsTotal: number } | null;
}

const iso = (instant: Date | null): string | null => instant?.toISOString() ?? null;

export function deletionStatusResource(
  row: DeletionRow,
  scheduledBy: PersonRef | undefined,
): DeletionStatusResource {
  return {
    deletionStatus: row.deletion_status,
    deletionDueAt: iso(row.deletion_due_at),
    scheduledBy: scheduledBy ? { id: scheduledBy.id, displayName: scheduledBy.displayName } : null,
    scheduledAt: iso(row.deletion_scheduled_at),
    startedAt: iso(row.purge_started_at),
    deletedAt: iso(row.deleted_at),
    progress:
      row.deletion_status < DeletionStatus.Deleting
        ? null
        : {
            step: PURGE_STEPS[row.purge_steps_done] ?? null,
            stepsDone: row.purge_steps_done,
            stepsTotal: PURGE_STEPS.length,
          },
  };
}
