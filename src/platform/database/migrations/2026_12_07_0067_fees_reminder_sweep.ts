import { sql, type Kysely } from 'kysely';

/**
 * The worker's daily fee sweep needs the list of Institutions that have an unpaid instalment in a window of due dates
 * (PRD 8.6), and no tenant to ask under. `maintenance.fee_reminder_institutions(p_from, p_through)` answers it: each
 * Society and Institution that has an active account with an instalment still unpaid and due from `p_from` to
 * `p_through`, whose Institution is active. Like the other sweep functions it runs as the table owner, whom forced
 * row-level security binds, so the owner role gets read policies on the three tables it reads; the app role gets none of
 * them and may only call the function. The reminders themselves are written per Institution, under its own tenant
 * settings.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  for (const table of ['student_fee_instalments', 'student_fee_accounts', 'institutions']) {
    await sql`
      do $$
      begin
        execute format(
          ${sql.lit(`create policy ${table}_sweeper_select on public.${table} for select to %I using (true)`)},
          current_user
        );
      end;
      $$
    `.execute(db);
  }
  await sql`
    create function maintenance.fee_reminder_institutions(p_from date, p_through date)
    returns table (society_id uuid, institution_id uuid)
    language sql
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select distinct i.society_id, i.institution_id
        from public.student_fee_instalments i
        join public.student_fee_accounts a
          on a.id = i.fee_account_id and a.institution_id = i.institution_id
        join public.institutions n on n.id = i.institution_id and n.status = 1
       where i.amount_paid < i.amount_due
         and i.due_date between p_from and p_through
         and a.account_status = 1
    $$
  `.execute(db);
  await sql`revoke all on function maintenance.fee_reminder_institutions(date, date) from public`.execute(
    db,
  );
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant execute on function maintenance.fee_reminder_institutions(date, date) to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the fee reminder sweep in production');
  }
  await sql`drop function if exists maintenance.fee_reminder_institutions(date, date)`.execute(db);
  for (const table of ['student_fee_instalments', 'student_fee_accounts', 'institutions']) {
    await sql`drop policy if exists ${sql.id(`${table}_sweeper_select`)} on ${sql.table(table)}`.execute(
      db,
    );
  }
}
