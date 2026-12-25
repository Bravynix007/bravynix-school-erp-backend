import { Injectable } from '@nestjs/common';
import { sql, type Selectable } from 'kysely';
import type { Tx } from '../database/index.js';
import { DeletionStatus } from './record-rules.js';
import type { SocietiesTable } from './tenancy.tables.js';

/** A Society as its deletion needs to know it, a tombstone included. */
export type DeletionRow = Pick<
  Selectable<SocietiesTable>,
  | 'id'
  | 'name'
  | 'status'
  | 'version'
  | 'deletion_status'
  | 'deletion_due_at'
  | 'deletion_scheduled_at'
  | 'deletion_scheduled_by'
  | 'purge_started_at'
  | 'purge_steps_done'
  | 'purge_counts'
  | 'deletion_notice_emails'
  | 'deleted_at'
>;

const COLUMNS = [
  'id',
  'name',
  'status',
  'version',
  'deletion_status',
  'deletion_due_at',
  'deletion_scheduled_at',
  'deletion_scheduled_by',
  'purge_started_at',
  'purge_steps_done',
  'purge_counts',
  'deletion_notice_emails',
  'deleted_at',
] as const;

/**
 * The deletion of a departed Society as Tenancy keeps it on `societies` and `institutions`, which stay private to this
 * module (SDD 9.3 rule 1). Every query runs in the caller's transaction, as Super Admin.
 */
@Injectable()
export class SocietyDeletionRecords {
  /** `undefined` when there is no such Society. `lock` holds the row until the transaction ends. */
  find(tx: Tx, id: string, lock = false): Promise<DeletionRow | undefined> {
    let query = tx.selectFrom('societies').select(COLUMNS).where('id', '=', id);
    if (lock) query = query.forUpdate();
    return query.executeTakeFirst();
  }

  /** Every Institution of the Society, deactivated and deleted ones included, by name. */
  institutions(tx: Tx, societyId: string): Promise<{ id: string; code: string; name: string }[]> {
    return tx
      .selectFrom('institutions')
      .select(['id', 'code', 'name'])
      .where('society_id', '=', societyId)
      .orderBy(sql`lower(name)`)
      .orderBy('id')
      .execute();
  }

  async schedule(
    tx: Tx,
    id: string,
    schedule: { at: Date; dueAt: Date; by: string },
  ): Promise<void> {
    await tx
      .updateTable('societies')
      .set({
        deletion_status: DeletionStatus.Scheduled,
        deletion_due_at: schedule.dueAt,
        deletion_scheduled_at: schedule.at,
        deletion_scheduled_by: schedule.by,
        updated_by: schedule.by,
      })
      .where('id', '=', id)
      .execute();
  }

  async cancel(tx: Tx, id: string, by: string): Promise<void> {
    await tx
      .updateTable('societies')
      .set({
        deletion_status: DeletionStatus.None,
        deletion_due_at: null,
        deletion_scheduled_at: null,
        deletion_scheduled_by: null,
        deletion_reminded_at: null,
        updated_by: by,
      })
      .where('id', '=', id)
      .execute();
  }

  /** The Societies whose purge is to run: scheduled ones that are due, and ones already started and not finished. */
  async due(tx: Tx, now: Date): Promise<{ id: string; scheduledBy: string }[]> {
    const rows = await tx
      .selectFrom('societies')
      .select(['id', 'deletion_scheduled_by'])
      .where((eb) =>
        eb.or([
          eb.and([
            eb('deletion_status', '=', DeletionStatus.Scheduled),
            eb('deletion_due_at', '<=', now),
          ]),
          eb('deletion_status', '=', DeletionStatus.Deleting),
        ]),
      )
      .orderBy('deletion_due_at')
      .execute();
    return rows.map((row) => ({ id: row.id, scheduledBy: row.deletion_scheduled_by! }));
  }

  /** The scheduled Societies due by `before` whose Owners have not been reminded. */
  toRemind(tx: Tx, before: Date): Promise<{ id: string }[]> {
    return tx
      .selectFrom('societies')
      .select('id')
      .where('deletion_status', '=', DeletionStatus.Scheduled)
      .where('deletion_reminded_at', 'is', null)
      .where('deletion_due_at', '<=', before)
      .execute();
  }

  /** Notes that the reminder went; false when another look got there first, or the deletion was cancelled. */
  async markReminded(tx: Tx, id: string, at: Date): Promise<boolean> {
    const done = await tx
      .updateTable('societies')
      .set({ deletion_reminded_at: at })
      .where('id', '=', id)
      .where('deletion_status', '=', DeletionStatus.Scheduled)
      .where('deletion_reminded_at', 'is', null)
      .executeTakeFirst();
    return done.numUpdatedRows === 1n;
  }

  /** Scheduled to Deleting: from here on the deletion cannot be cancelled. */
  async start(tx: Tx, id: string, at: Date, noticeEmails: string[]): Promise<void> {
    await tx
      .updateTable('societies')
      .set({
        deletion_status: DeletionStatus.Deleting,
        purge_started_at: at,
        deletion_notice_emails: noticeEmails,
      })
      .where('id', '=', id)
      .execute();
  }

  /**
   * False when the Society's purge has begun. Otherwise holds the row for the rest of the transaction, so a purge does
   * not begin while something is being made from the Society's data.
   */
  async holdBeforePurge(tx: Tx, id: string): Promise<boolean> {
    const row = await tx
      .selectFrom('societies')
      .select('deletion_status')
      .where('id', '=', id)
      .forShare()
      .executeTakeFirst();
    return row !== undefined && row.deletion_status < DeletionStatus.Deleting;
  }

  /** Adds `removed` to the count of `what`, in the transaction that removed them. */
  async count(tx: Tx, id: string, what: string, removed: number): Promise<void> {
    if (removed === 0) return;
    await sql`
      update societies
         set purge_counts = jsonb_set(
               purge_counts, array[${what}::text],
               to_jsonb(coalesce((purge_counts ->> ${what}::text)::integer, 0) + ${removed}::integer)
             )
       where id = ${id}
    `.execute(tx);
  }

  async stepsDone(tx: Tx, id: string, steps: number): Promise<void> {
    await tx
      .updateTable('societies')
      .set({ purge_steps_done: steps })
      .where('id', '=', id)
      .execute();
  }

  /**
   * Clears everything of the Society and its Institutions that a tombstone does not keep (design 5): contact details,
   * addresses, places, map positions and logos. Names, codes, boards, GSTINs and dates stay.
   */
  async clearProfiles(tx: Tx, societyId: string, by: string): Promise<void> {
    await tx
      .updateTable('societies')
      .set({
        description: null,
        email: null,
        country_code: null,
        phone_number: null,
        website: null,
        founded_date: null,
        address_line_1: null,
        address_line_2: null,
        pincode: null,
        logo_file_id: null,
        updated_by: by,
      })
      .where('id', '=', societyId)
      .execute();
    await tx
      .updateTable('institutions')
      .set({
        affiliation_number: null,
        email: null,
        country_code: null,
        phone_number: null,
        telephone: null,
        // The column takes no empty value.
        address_line_1: 'Removed',
        address_line_2: null,
        pincode: null,
        country_id: null,
        state_id: null,
        city_id: null,
        latitude: null,
        longitude: null,
        logo_file_id: null,
        updated_by: by,
      })
      .where('society_id', '=', societyId)
      .execute();
  }

  /** Deleting to Deleted: the rows are tombstones, and the Owners' addresses are no longer held. */
  async finish(tx: Tx, id: string, at: Date): Promise<void> {
    await tx
      .updateTable('institutions')
      .set({ status: 0, deleted_at: at })
      .where('society_id', '=', id)
      .execute();
    await tx
      .updateTable('societies')
      .set({
        deletion_status: DeletionStatus.Deleted,
        deleted_at: at,
        deletion_notice_emails: null,
      })
      .where('id', '=', id)
      .execute();
  }
}
