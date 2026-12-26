import { sql, type Kysely } from 'kysely';

/**
 * "Show to school" on the proof of a platform payment (PRD 9.3, API design PLT-73 and BIL-05).
 *
 * - `platform_due_proofs.shown_to_school`: false for every proof there already is, and for a new one until Super Admin
 *   ticks it. Super Admin may change that column and nothing else of a proof.
 * - The Society's Owner reads a shown proof of their own Society and its file. A private proof stays as unknown to them
 *   as before, and an Institution Admin reads none.
 */
const SUPER_ADMIN = sql`app_current_role_code() = 1`;
const OWNER_OF_SOCIETY = sql`app_current_role_code() = 2 and society_id = app_current_society_id()`;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table platform_due_proofs add column shown_to_school boolean not null default false
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant update (shown_to_school) on table platform_due_proofs to erp_app;
      end if;
    end;
    $$
  `.execute(db);
  await sql`
    create policy platform_due_proofs_update on platform_due_proofs for update
      using (${SUPER_ADMIN}) with check (${SUPER_ADMIN})
  `.execute(db);
  await sql`
    create policy platform_due_proofs_select_shown on platform_due_proofs for select
      using (${OWNER_OF_SOCIETY} and shown_to_school)
  `.execute(db);
  await sql`
    create policy files_select_shown_proof on files for select
      using (
        purpose = 15
        and ${OWNER_OF_SOCIETY}
        and institution_id = any (app_current_institution_ids())
        and exists (
          select 1 from platform_due_proofs p where p.file_id = files.id and p.shown_to_school
        )
      )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop which payment proofs schools are shown in production');
  }
  await sql`drop policy if exists files_select_shown_proof on files`.execute(db);
  await sql`drop policy if exists platform_due_proofs_select_shown on platform_due_proofs`.execute(
    db,
  );
  await sql`drop policy if exists platform_due_proofs_update on platform_due_proofs`.execute(db);
  await sql`
    alter table platform_due_proofs drop column if exists shown_to_school
  `.execute(db);
}
