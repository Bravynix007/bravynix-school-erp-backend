import { sql, type Kysely } from 'kysely';

/**
 * Holds a place for a question while the assistant is answering it (API design 10.24). An answer takes seconds, and the
 * daily limit and the monthly cap count answered questions only, so questions started together would all pass the
 * check. `ai_reserve_question` counts the answered questions and the places held, under a lock on the child and on the
 * school, and holds one more only if both limits allow; `ai_release_question` gives the place back, in the transaction
 * that records the call. A place nobody released (a crash) expires on its own.
 *
 * The table has no right for the app role: both functions run as the owner, only for a child of the caller, as
 * `ai_record_call` does. Rows live for seconds, so there are no standard columns beyond the time they were made.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table ai_question_reservations (
      id uuid primary key,
      created_at timestamptz not null default now(),
      expires_at timestamptz not null,
      society_id uuid not null references societies (id),
      institution_id uuid not null references institutions (id),
      student_id uuid not null,
      user_id uuid not null references users (id)
    )
  `.execute(db);
  await sql`create index ix_ai_question_reservations_student on ai_question_reservations (student_id, expires_at)`.execute(
    db,
  );
  await sql`create index ix_ai_question_reservations_institution on ai_question_reservations (institution_id, expires_at)`.execute(
    db,
  );
  await sql`alter table ai_question_reservations enable row level security`.execute(db);
  await sql`alter table ai_question_reservations force row level security`.execute(db);
  // Only the functions below (which act as the platform while they run) and Super Admin reach it.
  await sql`
    create policy ai_question_reservations_platform on ai_question_reservations for all
      using (app_is_super_admin()) with check (app_is_super_admin())
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke all on table ai_question_reservations from erp_app;
      end if;
    end;
    $$
  `.execute(db);

  await sql`
    create function ai_reserve_question(
      p_reservation_id uuid, p_student_id uuid, p_chat_date date, p_month_start date,
      p_daily_limit integer, p_monthly_cap integer, p_ttl_seconds integer
    ) returns table (outcome text, asked_today integer)
    language plpgsql
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
    declare
      caller_role text := current_setting('app.role_code', true);
      caller_society text := current_setting('app.society_id', true);
      caller_institutions text := current_setting('app.institution_ids', true);
      caller uuid := app_current_person_id();
      child record;
      answered integer;
      held integer;
      month_answered bigint;
      month_held integer;
    begin
      if app_current_role_code() is distinct from 5 or caller is null
         or p_student_id is null or p_student_id <> all (app_current_child_ids()) then
        raise exception 'the question is not about a child of the caller' using errcode = '42501';
      end if;
      select st.society_id, st.institution_id into child from students st where st.id = p_student_id;
      if not found then
        raise exception 'the question is not about a child of the caller' using errcode = '42501';
      end if;
      perform set_config('app.role_code', '1', true);
      perform set_config('app.society_id', child.society_id::text, true);
      perform set_config('app.institution_ids', child.institution_id::text, true);
      -- The school first, then the child, always in this order, so two questions cannot wait for each other.
      perform pg_advisory_xact_lock(hashtextextended('ai:institution:' || child.institution_id::text, 0));
      perform pg_advisory_xact_lock(hashtextextended('ai:child:' || p_student_id::text, 0));
      delete from ai_question_reservations r
      where r.institution_id = child.institution_id and r.expires_at < now();
      -- One statement, so one snapshot: a call recorded and released by another transaction meanwhile is seen
      -- as an answer and not as a place, or as a place and not as an answer, never as neither.
      select
        (select count(*)::integer from ai_usage_events e
          where e.student_id = p_student_id and e.call_outcome = 1
            and e.created_at >= (p_chat_date::timestamp at time zone 'Asia/Kolkata')
            and e.created_at < ((p_chat_date + 1)::timestamp at time zone 'Asia/Kolkata')),
        (select count(*)::integer from ai_question_reservations r where r.student_id = p_student_id),
        (select coalesce(sum(d.question_count), 0) from ai_usage_daily d
          where d.institution_id = child.institution_id and d.usage_date between p_month_start and p_chat_date),
        (select count(*)::integer from ai_question_reservations r where r.institution_id = child.institution_id)
      into answered, held, month_answered, month_held;
      outcome := 'ok';
      asked_today := answered;
      if answered + held >= p_daily_limit then
        outcome := 'daily';
      elsif month_answered + month_held >= p_monthly_cap then
        outcome := 'monthly';
      else
        insert into ai_question_reservations (id, expires_at, society_id, institution_id, student_id, user_id)
        values (p_reservation_id, now() + make_interval(secs => p_ttl_seconds), child.society_id,
          child.institution_id, p_student_id, caller);
      end if;
      perform set_config('app.role_code', coalesce(caller_role, ''), true);
      perform set_config('app.society_id', coalesce(caller_society, ''), true);
      perform set_config('app.institution_ids', coalesce(caller_institutions, ''), true);
      return next;
    end;
    $$
  `.execute(db);
  await sql`
    create function ai_release_question(p_reservation_id uuid) returns void
    language plpgsql
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
    declare
      caller_role text := current_setting('app.role_code', true);
    begin
      if app_current_role_code() is distinct from 5 or app_current_person_id() is null then
        raise exception 'the question is not about a child of the caller' using errcode = '42501';
      end if;
      perform set_config('app.role_code', '1', true);
      delete from ai_question_reservations r
      where r.id = p_reservation_id and r.user_id = app_current_person_id();
      perform set_config('app.role_code', coalesce(caller_role, ''), true);
    end;
    $$
  `.execute(db);
  await sql`revoke all on function ai_reserve_question(uuid, uuid, date, date, integer, integer, integer) from public`.execute(
    db,
  );
  await sql`revoke all on function ai_release_question(uuid) from public`.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant execute on function ai_reserve_question(uuid, uuid, date, date, integer, integer, integer) to erp_app;
        grant execute on function ai_release_question(uuid) to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the AI reservations in production');
  }
  await sql`drop function if exists ai_release_question(uuid)`.execute(db);
  await sql`drop function if exists ai_reserve_question(uuid, uuid, date, date, integer, integer, integer)`.execute(
    db,
  );
  await sql`drop table if exists ai_question_reservations`.execute(db);
}
