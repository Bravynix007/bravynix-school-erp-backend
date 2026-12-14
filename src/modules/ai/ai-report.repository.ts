import { Injectable } from '@nestjs/common';
import type { Selectable } from 'kysely';
import {
  beforeCursor,
  cursorTimestamp,
  type CursorAt,
  type CursorPosition,
} from '../../common/pagination/pagination.js';
import type { Tx } from '../../platform/database/index.js';
import { AiReportStatus } from './ai.rules.js';
import type { ChatCopyMessage } from './ai-report.rules.js';
import type { AiReportsTable } from './ai.tables.js';

/**
 * A report as a Society Owner or Institution Admin reads it: never the chat copy (API design D7), so the column is
 * not in the query at all.
 */
export type AiReportScopeRow = Pick<
  Selectable<AiReportsTable>,
  | 'id'
  | 'created_at'
  | 'version'
  | 'society_id'
  | 'institution_id'
  | 'reason'
  | 'comment'
  | 'reported_answer'
  | 'report_status'
  | 'resolution_note'
  | 'status_changed_at'
  | 'chat_purged_at'
>;

/** A report as Super Admin reads it: the same, and who, which child and the chat copy (the detail only). */
export type AiReportPlatformRow = AiReportScopeRow &
  Pick<Selectable<AiReportsTable>, 'student_id' | 'reporter_user_id' | 'status_changed_by'> & {
    chat_copy: ChatCopyMessage[] | null;
  };

/** A row of a page, with its position for the next cursor. */
type Paged<Row> = Row & { cursorAt: CursorAt };

export interface NewAiReport {
  id: string;
  societyId: string;
  institutionId: string;
  studentId: string;
  reporterUserId: string;
  reportedMessageId: string;
  reportedAnswer: string;
  chatCopy: readonly ChatCopyMessage[];
  reason: number;
  comment: string | null;
}

export interface AiReportFilter {
  reportStatus?: number;
  societyId?: string;
  institutionId?: string;
}

const SCOPE_COLUMNS = [
  'id',
  'created_at',
  'version',
  'society_id',
  'institution_id',
  'reason',
  'comment',
  'reported_answer',
  'report_status',
  'resolution_note',
  'status_changed_at',
  'chat_purged_at',
] as const;

/** Queries on `ai_reports`; each runs in the caller's transaction, under row-level security. */
@Injectable()
export class AiReportRepository {
  /** Whether the caller already reported this answer. */
  async reported(tx: Tx, reporterUserId: string, messageId: string): Promise<boolean> {
    const row = await tx
      .selectFrom('ai_reports')
      .select('id')
      .where('reporter_user_id', '=', reporterUserId)
      .where('reported_message_id', '=', messageId)
      .executeTakeFirst();
    return row !== undefined;
  }

  async insert(tx: Tx, report: NewAiReport): Promise<{ id: string; created_at: Date }> {
    return tx
      .insertInto('ai_reports')
      .values({
        id: report.id,
        society_id: report.societyId,
        institution_id: report.institutionId,
        student_id: report.studentId,
        reporter_user_id: report.reporterUserId,
        reported_message_id: report.reportedMessageId,
        reported_answer: report.reportedAnswer,
        chat_copy: JSON.stringify(report.chatCopy),
        reason: report.reason,
        comment: report.comment,
        created_by: report.reporterUserId,
        updated_by: report.reporterUserId,
      })
      .returning(['id', 'created_at'])
      .executeTakeFirstOrThrow();
  }

  /** A page of the caller's reports, newest first, one more than `limit` so the page knows whether there is a next. */
  scopePage(
    tx: Tx,
    filter: AiReportFilter,
    after: CursorPosition | undefined,
    limit: number,
  ): Promise<Paged<AiReportScopeRow>[]> {
    return tx
      .selectFrom('ai_reports')
      .select([...SCOPE_COLUMNS, cursorTimestamp('created_at').as('cursorAt')])
      .$if(filter.reportStatus !== undefined, (qb) =>
        qb.where('report_status', '=', filter.reportStatus!),
      )
      .$if(filter.societyId !== undefined, (qb) => qb.where('society_id', '=', filter.societyId!))
      .$if(filter.institutionId !== undefined, (qb) =>
        qb.where('institution_id', '=', filter.institutionId!),
      )
      .$if(after !== undefined, (qb) => qb.where(beforeCursor(after!)))
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
  }

  scopeOne(tx: Tx, id: string): Promise<AiReportScopeRow | undefined> {
    return tx
      .selectFrom('ai_reports')
      .select([...SCOPE_COLUMNS, cursorTimestamp('created_at').as('cursorAt')])
      .where('id', '=', id)
      .executeTakeFirst();
  }

  /** A page for Super Admin: the list leaves out the chat copy too, which only the detail carries. */
  async platformPage(
    tx: Tx,
    filter: AiReportFilter,
    after: CursorPosition | undefined,
    limit: number,
  ): Promise<Paged<AiReportPlatformRow>[]> {
    const rows = await tx
      .selectFrom('ai_reports')
      .select([
        ...SCOPE_COLUMNS,
        'student_id',
        'reporter_user_id',
        'status_changed_by',
        cursorTimestamp('created_at').as('cursorAt'),
      ])
      .$if(filter.reportStatus !== undefined, (qb) =>
        qb.where('report_status', '=', filter.reportStatus!),
      )
      .$if(filter.societyId !== undefined, (qb) => qb.where('society_id', '=', filter.societyId!))
      .$if(filter.institutionId !== undefined, (qb) =>
        qb.where('institution_id', '=', filter.institutionId!),
      )
      .$if(after !== undefined, (qb) => qb.where(beforeCursor(after!)))
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    return rows.map((row) => ({ ...row, chat_copy: null }));
  }

  /** One report with its chat copy, for Super Admin; `lock` holds the row for a change. */
  async platformOne(tx: Tx, id: string, lock = false): Promise<AiReportPlatformRow | undefined> {
    let query = tx
      .selectFrom('ai_reports')
      .select([
        ...SCOPE_COLUMNS,
        'student_id',
        'reporter_user_id',
        'status_changed_by',
        'chat_copy',
        cursorTimestamp('created_at').as('cursorAt'),
      ])
      .where('id', '=', id);
    if (lock) query = query.forUpdate();
    const row = await query.executeTakeFirst();
    return row && { ...row, chat_copy: row.chat_copy as ChatCopyMessage[] | null };
  }

  /** Moves a report on. Resolving empties the reported answer and the chat copy and stamps when (DDD 9.11). */
  async changeStatus(
    tx: Tx,
    id: string,
    change: {
      reportStatus: number;
      resolutionNote: string | null;
      at: Date;
      by: string;
    },
  ): Promise<void> {
    const resolved = change.reportStatus === AiReportStatus.resolved;
    await tx
      .updateTable('ai_reports')
      .set({
        report_status: change.reportStatus,
        resolution_note: change.resolutionNote,
        status_changed_at: change.at,
        status_changed_by: change.by,
        updated_by: change.by,
        ...(resolved ? { reported_answer: null, chat_copy: null, chat_purged_at: change.at } : {}),
      })
      .where('id', '=', id)
      .execute();
  }

  /** How many reports are not resolved yet: the number on the Super Admin dashboard (PLT-01). */
  async openCount(tx: Tx): Promise<number> {
    const row = await tx
      .selectFrom('ai_reports')
      .select((eb) => eb.fn.countAll<string>().as('total'))
      .where('report_status', '<>', AiReportStatus.resolved)
      .executeTakeFirstOrThrow();
    return Number(row.total);
  }
}
