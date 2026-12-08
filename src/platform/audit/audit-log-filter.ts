import { AppException } from '../../common/http/app-exception.js';
import { FieldErrorCode } from '../../common/http/error-codes.js';
import { nextIstMidnight, startOfIstDay } from '../../common/time/clock.js';
import { fieldError } from '../../common/validation/field-error.js';
import type { AuditLogFilterDto } from './audit-log.dto.js';

/**
 * The days of a request as instants: `from` is the start of that day in India time and `to` the start of the day
 * after it, so both days are whole. A `to` before `from` is 400 `INVALID_VALUE` on `to`.
 */
export function auditLogDays(query: Pick<AuditLogFilterDto, 'from' | 'to'>): {
  from: Date | undefined;
  until: Date | undefined;
} {
  const from = query.from === undefined ? undefined : startOfIstDay(query.from);
  const until = query.to === undefined ? undefined : nextIstMidnight(startOfIstDay(query.to));
  if (query.from !== undefined && query.to !== undefined && query.to < query.from) {
    throw AppException.validation([fieldError('to', FieldErrorCode.INVALID_VALUE)]);
  }
  return { from, until };
}

/** What a request narrows the log by, without paging: the key of its cursor, so a cursor cannot be reused with other filters. */
export function auditLogFilterKey(
  query: AuditLogFilterDto,
  societyId: string | null,
): Record<string, unknown> {
  return {
    societyId,
    institutionId: query.institutionId ?? null,
    actorId: query.actorId ?? null,
    action: query.action ?? null,
    entityType: query.entityType ?? null,
    entityId: query.entityId ?? null,
    from: query.from ?? null,
    to: query.to ?? null,
  };
}
