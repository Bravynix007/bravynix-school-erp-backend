import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Tx } from '../database/index.js';
import type { TableReference } from './society-deletion.rules.js';

/** Why an account stays when the Society it is part of goes. */
export type KeptReason = 'platform_admin' | 'other_society';

/** An account of the Society, with why it stays; `null` when it goes with the Society. */
export interface SocietyAccount {
  userId: string;
  keptReason: KeptReason | null;
}

/** A file of the Society whose object is still to be removed. */
export interface SocietyFile {
  id: string;
  objectKey: string;
}

/** What one Institution holds, as the deletion preview counts it. */
export interface InstitutionContents {
  students: number;
  staff: number;
  guardians: number;
  files: number;
  fileBytes: number;
}

const KEPT_REASONS: Readonly<Record<number, KeptReason>> = {
  1: 'platform_admin',
  2: 'other_society',
};

/**
 * What the deletion of a departed Society reads and removes, through the `maintenance` functions (migration 0091). The
 * destructive ones refuse a Society that is not being deleted.
 */
@Injectable()
export class SocietyDeletionRepository {
  async accounts(tx: Tx, societyId: string): Promise<SocietyAccount[]> {
    const { rows } = await sql<{ user_id: string; kept_reason: number | null }>`
      select user_id, kept_reason from maintenance.society_accounts(${societyId}::uuid) order by user_id
    `.execute(tx);
    return rows.map((row) => ({
      userId: row.user_id,
      keptReason: row.kept_reason === null ? null : KEPT_REASONS[row.kept_reason]!,
    }));
  }

  /** What each Institution of the Society holds, by Institution ID. */
  async contents(tx: Tx, societyId: string): Promise<Map<string, InstitutionContents>> {
    const { rows } = await sql<{
      institution_id: string;
      students: number;
      staff: number;
      guardians: number;
      files: number;
      file_bytes: number;
    }>`select * from maintenance.society_contents(${societyId}::uuid)`.execute(tx);
    return new Map(
      rows.map((row) => [
        row.institution_id,
        {
          students: row.students,
          staff: row.staff,
          guardians: row.guardians,
          files: row.files,
          fileBytes: row.file_bytes,
        },
      ]),
    );
  }

  /** Up to `limit` files of the Society whose objects are still to be removed. */
  async files(tx: Tx, societyId: string, limit: number): Promise<SocietyFile[]> {
    const { rows } = await sql<{ id: string; object_key: string }>`
      select * from maintenance.society_files(${societyId}::uuid, ${limit}::integer)
    `.execute(tx);
    return rows.map((row) => ({ id: row.id, objectKey: row.object_key }));
  }

  /** Marks files whose objects are gone as Deleted; says how many. */
  async settleFiles(tx: Tx, societyId: string, ids: readonly string[]): Promise<number> {
    const { rows } = await sql<{ settled: number }>`
      select maintenance.settle_society_files(${societyId}::uuid, ${sql.val(ids)}::uuid[]) as settled
    `.execute(tx);
    return rows[0]!.settled;
  }

  /**
   * Deletes up to `limit` of the audit entries, of no Society, about the next `accounts` accounts that go; says how
   * many. Run until it answers less than `limit`, then end those accounts.
   */
  async purgeAccountLog(
    tx: Tx,
    societyId: string,
    accounts: number,
    limit: number,
  ): Promise<number> {
    const { rows } = await sql<{ removed: number }>`
      select maintenance.purge_society_account_log(
        ${societyId}::uuid, ${accounts}::integer, ${limit}::integer
      ) as removed
    `.execute(tx);
    return rows[0]!.removed;
  }

  /**
   * Anonymises up to `limit` of the accounts that go with the Society and removes their own data. Says how many rows of
   * each table went, and under `accounts` how many accounts: less than `limit` once all are done.
   */
  async purgeAccounts(tx: Tx, societyId: string, limit: number): Promise<Record<string, number>> {
    const { rows } = await sql<{ removed: Record<string, number> }>`
      select maintenance.purge_society_accounts(${societyId}::uuid, ${limit}::integer) as removed
    `.execute(tx);
    return rows[0]!.removed;
  }

  /** Deletes up to `limit` of the Society's rows of `table`; says how many. */
  async purgeRows(tx: Tx, societyId: string, table: string, limit: number): Promise<number> {
    const { rows } = await sql<{ removed: number }>`
      select maintenance.purge_society_rows(${societyId}::uuid, ${table}, ${limit}::integer) as removed
    `.execute(tx);
    return rows[0]!.removed;
  }

  /** Deletes up to `limit` of the school's audit entries, keeping BravyNix's own of `keptTypes`; says how many. */
  async purgeAudit(
    tx: Tx,
    societyId: string,
    keptTypes: readonly string[],
    limit: number,
  ): Promise<number> {
    const { rows } = await sql<{ removed: number }>`
      select maintenance.purge_society_audit(
        ${societyId}::uuid, ${sql.val([...keptTypes])}::text[], ${limit}::integer
      ) as removed
    `.execute(tx);
    return rows[0]!.removed;
  }

  /** The foreign keys of the schema, which say in what order rows can be deleted. */
  async references(tx: Tx): Promise<TableReference[]> {
    const { rows } = await sql<TableReference>`
      select c.relname as child, p.relname as parent
        from pg_catalog.pg_constraint k
        join pg_catalog.pg_class c on c.oid = k.conrelid
        join pg_catalog.pg_class p on p.oid = k.confrelid
       where k.contype = 'f' and k.conparentid = 0 and c.relnamespace = 'public'::regnamespace
    `.execute(tx);
    return rows;
  }
}
