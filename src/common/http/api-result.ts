import { HttpStatus } from '@nestjs/common';
import { ResultCode } from './error-codes.js';

export interface PageMeta {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
}

export interface CursorMeta {
  limit: number;
  nextCursor: string | null;
  hasMore: boolean;
}

export type ListMeta = PageMeta | CursorMeta;

/** What a write that went through but needs a second look says besides its data, such as an over-full section. */
export interface WarningMeta {
  warnings: string[];
}

/** The academic years a screen offers to be chosen among, beside an answer that is about one of them (FEE-07). */
export interface YearsMeta {
  years: { id: string; name: string; isCurrent: boolean }[];
}

/** The cards of the home screen that could not be computed; the rest of the answer is whole (API design 10.27). */
export interface FailedCardsMeta {
  failedCards: string[];
}

export type ResultMeta = ListMeta | WarningMeta | YearsMeta | FailedCardsMeta;

/** The meta of a write that went through with these warnings. */
export const warnings = (...codes: string[]): WarningMeta => ({ warnings: codes });

/** The response envelope every endpoint returns (API design 7.1). */
export interface ApiEnvelope<T = unknown> {
  success: boolean;
  statusCode: number;
  code: string;
  message: string;
  data: T | null;
  meta: ResultMeta | null;
  errors?: { field: string; code: string; message: string; params?: Record<string, unknown> }[];
  requestId: string;
  [extra: string]: unknown;
}

const envelopes = new WeakSet<object>();

/**
 * Marks a body as an envelope this API built. Only marked bodies set the
 * HTTP status (API design 7.1), so a `@RawResponse` body that happens to
 * have `success` and `statusCode` keys is sent as it is.
 */
export function markEnvelope<T extends ApiEnvelope>(body: T): T {
  envelopes.add(body);
  return body;
}

export function isMarkedEnvelope(body: unknown): body is ApiEnvelope {
  return typeof body === 'object' && body !== null && envelopes.has(body);
}

/**
 * What a controller returns when it needs more than plain data: a named
 * result code, a non-200 status, a custom message or list meta. Plain
 * return values are wrapped as `200 OK`.
 */
export class ApiResult<T> {
  constructor(
    readonly data: T,
    readonly options: {
      status?: HttpStatus;
      code?: string;
      message?: string;
      meta?: ResultMeta | null;
      /** Extra response headers, for example `Idempotent-Replayed`. */
      headers?: Readonly<Record<string, string>>;
    } = {},
  ) {}

  static ok<T>(data: T, code: string = ResultCode.OK, message?: string): ApiResult<T> {
    return new ApiResult(data, { status: HttpStatus.OK, code, message });
  }

  static created<T>(data: T, code: string = ResultCode.CREATED, message?: string): ApiResult<T> {
    return new ApiResult(data, { status: HttpStatus.CREATED, code, message });
  }

  static accepted<T>(data: T, code: string = ResultCode.ACCEPTED, message?: string): ApiResult<T> {
    return new ApiResult(data, { status: HttpStatus.ACCEPTED, code, message });
  }

  static list<T>(items: T[], meta: ListMeta | null): ApiResult<T[]> {
    return new ApiResult(items, { status: HttpStatus.OK, code: ResultCode.OK, meta });
  }
}
