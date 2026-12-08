import { sql, type Kysely } from 'kysely';

/**
 * The audit log is read by Society Owners alone (PRD 7.16, API design AUD-01; carried forward since Phase 3). The
 * first policy let every role of the Society read the rows of its Institutions, which no screen needed and which
 * would show an Institution Admin or a teacher who changed what. `audit_logs_select` now also needs the Owner role
 * (`app_current_role_code() = 2`); `audit_logs_select_own_reveals` still lets a person count their own reveals.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`drop policy audit_logs_select on audit_logs`.execute(db);
  await sql`
    create policy audit_logs_select on audit_logs for select
      using (
        app_current_role_code() = 2
        and society_id = app_current_society_id()
        and (institution_id is null or institution_id = any (app_current_institution_ids()))
      )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): the narrower policy is a security rule.
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing to drop the Owner-only rule of audit_logs_select in production: it is a security rule',
    );
  }
  await sql`drop policy audit_logs_select on audit_logs`.execute(db);
  await sql`
    create policy audit_logs_select on audit_logs for select
      using (
        society_id = app_current_society_id()
        and (institution_id is null or institution_id = any (app_current_institution_ids()))
      )
  `.execute(db);
}
