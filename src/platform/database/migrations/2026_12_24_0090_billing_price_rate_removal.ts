import { sql, type Kysely } from 'kysely';

/**
 * Platform billing, part 6: the Super Admin edits or deletes a rate that has not started (PLT-59, PLT-60; PRD 9.2).
 * The values of a rate are still never rewritten: the row is marked removed, and an edit adds a new one. The update
 * policy allows exactly that step, once, and only its two columns are granted. A removed row stays for the dues and
 * audit entries that name it, and frees its date for a new rate.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table institution_price_rates
      add column removed_at timestamptz,
      add column removed_by uuid references users (id),
      add constraint ck_institution_price_rates_removed
        check ((removed_at is null) = (removed_by is null))
  `.execute(db);
  await sql`
    alter table institution_price_rates drop constraint uq_institution_price_rates_effective
  `.execute(db);
  await sql`
    create unique index uq_institution_price_rates_effective
      on institution_price_rates (institution_id, effective_from_date)
      where removed_at is null
  `.execute(db);
  await sql`
    create policy institution_price_rates_update on institution_price_rates for update
      using (app_is_super_admin() and removed_at is null)
      with check (app_is_super_admin() and removed_at is not null)
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant update (removed_at, removed_by) on table institution_price_rates to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the institution_price_rates removal in production');
  }
  await sql`drop policy if exists institution_price_rates_update on institution_price_rates`.execute(
    db,
  );
  await sql`drop index if exists uq_institution_price_rates_effective`.execute(db);
  await sql`
    alter table institution_price_rates
      drop column if exists removed_at,
      drop column if exists removed_by,
      add constraint uq_institution_price_rates_effective unique (institution_id, effective_from_date)
  `.execute(db);
}
