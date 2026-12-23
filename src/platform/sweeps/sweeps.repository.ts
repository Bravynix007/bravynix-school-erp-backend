import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DatabaseService } from '../database/index.js';

/** A file that is due to go: its object is removed, then its row is settled. */
export interface DueFile {
  id: string;
  objectKey: string;
  /** The status the row was listed in; the row is marked only while it is still in it. */
  status: number;
}

/**
 * The clean-up the worker does across every Society, through the `maintenance` functions, outside any tenant: the
 * tables they touch are closed to the app role.
 */
@Injectable()
export class SweepsRepository {
  constructor(private readonly database: DatabaseService) {}

  /** Gives the Ready files that should go their `delete_after`; says how many. */
  async expireFiles(documentDays: number, graceHours: number): Promise<number> {
    const { rows } = await sql<{ expired: number }>`
      select maintenance.expire_files(${documentDays}::integer, ${graceHours}::integer) as expired
    `.execute(this.database.db);
    return rows[0]!.expired;
  }

  /** Up to `limit` files whose `delete_after` has passed. */
  async dueFiles(limit: number): Promise<DueFile[]> {
    const { rows } = await sql<{ id: string; object_key: string; file_status: number }>`
      select * from maintenance.expired_files(${limit}::integer)
    `.execute(this.database.db);
    return rows.map((row) => ({ id: row.id, objectKey: row.object_key, status: row.file_status }));
  }

  /** Marks the file Deleted; false when it is no longer in the status it was listed in. */
  async markDeleted(file: DueFile): Promise<boolean> {
    const { rows } = await sql<{ settled: boolean }>`
      select maintenance.settle_file_deleted(${file.id}::uuid, ${file.status}::smallint) as settled
    `.execute(this.database.db);
    return rows[0]!.settled;
  }

  /** Deletes the import runs that finished `days` ago; says how many. */
  async removeImportRuns(days: number): Promise<number> {
    const { rows } = await sql<{ removed: number }>`
      select maintenance.remove_import_runs(${days}::integer) as removed
    `.execute(this.database.db);
    return rows[0]!.removed;
  }

  /** Deletes the full Institution export runs that finished `days` ago; says how many. */
  async removeExportRuns(days: number): Promise<number> {
    const { rows } = await sql<{ removed: number }>`
      select maintenance.remove_export_runs(${days}::integer) as removed
    `.execute(this.database.db);
    return rows[0]!.removed;
  }

  /** Makes the monthly partitions of the inboxes from this month on; says how many were new. */
  async ensureInboxPartitions(monthsAhead: number): Promise<number> {
    const { rows } = await sql<{ made: number }>`
      select maintenance.ensure_inbox_partitions(current_date, ${monthsAhead}::integer) as made
    `.execute(this.database.db);
    return rows[0]!.made;
  }

  /**
   * Makes the yearly partitions of the attendance marks: last year (an academic year may have begun in it), this year
   * and `yearsAhead` more. Says how many were new.
   */
  async ensureAttendancePartitions(yearsAhead: number): Promise<number> {
    const { rows } = await sql<{ made: number }>`
      select maintenance.ensure_attendance_partitions(
        (extract(year from current_date) - 1)::integer, (${yearsAhead}::integer + 1)
      ) as made
    `.execute(this.database.db);
    return rows[0]!.made;
  }

  /** Makes the daily partitions of the AI chats from today (India time) on; says how many were new. */
  async ensureAiChatPartitions(daysAhead: number): Promise<number> {
    const { rows } = await sql<{ made: number }>`
      select maintenance.ensure_ai_chat_partitions(
        (now() at time zone 'Asia/Kolkata')::date, ${daysAhead}::integer
      ) as made
    `.execute(this.database.db);
    return rows[0]!.made;
  }

  /** Drops the AI chat partitions of every day before today in India: a chat lasts until 00:00 there (PRD decision 23). */
  async dropAiChatPartitions(): Promise<number> {
    const { rows } = await sql<{ dropped: number }>`
      select maintenance.drop_ai_chat_partitions_before((now() at time zone 'Asia/Kolkata')::date) as dropped
    `.execute(this.database.db);
    return rows[0]!.dropped;
  }

  /** Makes the monthly partitions of the AI usage log from this month on; says how many were new. */
  async ensureAiUsagePartitions(monthsAhead: number): Promise<number> {
    const { rows } = await sql<{ made: number }>`
      select maintenance.ensure_ai_usage_event_partitions(current_date, ${monthsAhead}::integer) as made
    `.execute(this.database.db);
    return rows[0]!.made;
  }

  /** Drops the AI usage partitions that ended `months` ago; says how many. */
  async dropAiUsagePartitions(months: number): Promise<number> {
    const { rows } = await sql<{ dropped: number }>`
      select maintenance.drop_ai_usage_event_partitions(${months}::integer) as dropped
    `.execute(this.database.db);
    return rows[0]!.dropped;
  }

  /** Drops the inbox partitions that ended `days` ago; says how many. */
  async dropInboxPartitions(days: number): Promise<number> {
    const { rows } = await sql<{ dropped: number }>`
      select maintenance.drop_inbox_partitions(${days}::integer) as dropped
    `.execute(this.database.db);
    return rows[0]!.dropped;
  }
}
