import { ErrorCode } from '../../common/http/error-codes.js';
import { AppException } from '../../common/http/app-exception.js';

/** What a Society or an Institution row shares: version and soft-delete status. */
export interface TenantRootRow {
  version: number;
  status: number;
}

/** A deactivated record keeps its data but takes no more changes. */
export function requireActive(row: TenantRootRow): void {
  if (row.status !== 1) throw AppException.conflict(ErrorCode.INVALID_STATE);
}

/** Only a deactivated record can be reactivated. */
export function requireDeactivated(row: TenantRootRow): void {
  if (row.status !== 0) throw AppException.conflict(ErrorCode.INVALID_STATE);
}

/** How far the deletion of a departed Society has got (PRD 9.10, DDD 14.4). */
export const DeletionStatus = { None: 0, Scheduled: 1, Deleting: 2, Deleted: 3 } as const;
export type DeletionStatus = (typeof DeletionStatus)[keyof typeof DeletionStatus];
