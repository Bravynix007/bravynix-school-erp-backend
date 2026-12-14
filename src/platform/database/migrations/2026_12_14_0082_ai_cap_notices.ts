import { sql, type Kysely } from 'kysely';

/**
 * Says once that an Institution's questions this month reached 80% or 100% of its cap (API design 10.28a). The notice
 * is sent by the question that crosses the line, and questions run side by side, so the line is claimed in this table
 * and only the one that wins the claim sends it: one notice per Institution, month and level, whatever the order of
 * the answers. `ai_claim_cap_notice` runs as the owner for a child of the caller, as `ai_record_call` does; the app role
 * has no right on the table. Rows are one a month a level, kept with the usage.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table ai_cap_notices (
      institution_id uuid not null references institutions (id),
      month_start date not null,
      level smallint not null,
      society_id uuid not null references societies (id),
      created_at timestamptz not null default now(),
      constraint pk_ai_cap_notices primary key (institution_id, month_start, level),
      constraint ck_ai_cap_notices_level check (level in (80, 100)),
      constraint ck_ai_cap_notices_month check (extract(day from month_start) = 1)
    )
  `.execute(db);
  await sql`alter table ai_cap_notices enable row level security`.execute(db);
  await sql`alter table ai_cap_notices force row level security`.execute(db);
  await sql`
    create policy ai_cap_notices_platform on ai_cap_notices for all
      using (app_is_super_admin()) with check (app_is_super_admin())
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke all on table ai_cap_notices from erp_app;
      end if;
    end;
    $$
  `.execute(db);

  await sql`
    create function ai_claim_cap_notice(p_student_id uuid, p_month_start date, p_level smallint) returns boolean
    language plpgsql
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
    declare
      caller_role text := current_setting('app.role_code', true);
      child record;
      claimed integer;
    begin
      if app_current_role_code() is distinct from 5 or app_current_person_id() is null
         or p_student_id is null or p_student_id <> all (app_current_child_ids()) then
        raise exception 'the notice is not about a child of the caller' using errcode = '42501';
      end if;
      select st.society_id, st.institution_id into child from students st where st.id = p_student_id;
      if not found then
        raise exception 'the notice is not about a child of the caller' using errcode = '42501';
      end if;
      perform set_config('app.role_code', '1', true);
      insert into ai_cap_notices (institution_id, month_start, level, society_id)
      values (child.institution_id, p_month_start, p_level, child.society_id)
      on conflict do nothing;
      get diagnostics claimed = row_count;
      perform set_config('app.role_code', coalesce(caller_role, ''), true);
      return claimed > 0;
    end;
    $$
  `.execute(db);
  await sql`revoke all on function ai_claim_cap_notice(uuid, date, smallint) from public`.execute(
    db,
  );
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant execute on function ai_claim_cap_notice(uuid, date, smallint) to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the AI cap notices in production');
  }
  await sql`drop function if exists ai_claim_cap_notice(uuid, date, smallint)`.execute(db);
  await sql`drop table if exists ai_cap_notices`.execute(db);
}
