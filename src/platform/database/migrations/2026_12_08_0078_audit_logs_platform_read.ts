import { sql, type Kysely } from 'kysely';

/**
 * Super Admin reads the whole audit log (PRD 7.16, API design PLT-37): every Society's entries, and the entries that
 * have no Society, such as a login or a platform action. `audit_logs_select` (0070) admits an Owner of the Society
 * alone, so a second select policy admits the Super Admin role. Policies of one command are joined with "or", so
 * nobody else gains a row.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create policy audit_logs_select_platform on audit_logs for select
      using (app_is_super_admin())
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): the console reads the log through this policy.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the Super Admin read of audit_logs in production');
  }
  await sql`drop policy if exists audit_logs_select_platform on audit_logs`.execute(db);
}
