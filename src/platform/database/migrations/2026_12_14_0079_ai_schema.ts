import { sql, type Kysely } from 'kysely';

/**
 * The AI assistant's tables (DDD 9.11; PRD 7.15, decisions 23, 38 to 40; API design AI-01 to AI-06, PLT-34 to
 * PLT-36, PLT-46, PLT-47). Phase 9, slice B1.
 *
 * - `ai_chat_messages`: today's chat of one parent account about one child, partitioned by `chat_date` (the India
 *   date), one partition a day. At 00:00 IST the worker drops yesterday's partition, so nothing is deleted row by
 *   row (DDD A12). A person reads and writes only their own rows; the app role cannot update or delete.
 * - `ai_reports`: a reported answer with a copy of that day's chat. The reporter inserts; an Institution Admin or
 *   Society Owner reads their scope (the repository never selects `chat_copy`, API design D7); Super Admin reads all
 *   and alone changes the status.
 * - `ai_usage_daily`: one row per Institution per day, added to on every call. The cap check reads at most 31 rows.
 * - `ai_usage_events`: one row per call, no text, partitioned by month and kept 13 months.
 * - `ai_institution_settings`: the switch and the monthly cap Super Admin keeps; no row means the defaults.
 * - `maintenance.ensure_ai_chat_partitions`, `drop_ai_chat_partitions_before`, `ensure_ai_usage_event_partitions` and
 *   `drop_ai_usage_event_partitions` make and drop the partitions as the inbox's functions do: they run as their
 *   owner with a fixed search_path, hold no business rule, and the app role has no right on a partition by name.
 *   There is no default partition, so the sweep keeps days and months ahead.
 */
/** The Society of a row is the child's, so a row cannot be filed under another Society than the child's. */
const childsSociety = (table: string): string =>
  `society_id = (select s.society_id from students s where s.id = ${table}.student_id)`;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table ai_chat_messages (
      id uuid not null default gen_random_uuid(),
      chat_date date not null,
      created_at timestamptz not null default now(),
      society_id uuid not null references societies (id),
      institution_id uuid not null references institutions (id),
      student_id uuid not null,
      user_id uuid not null references users (id),
      sender smallint not null,
      content text not null,
      input_tokens integer,
      output_tokens integer,
      constraint pk_ai_chat_messages primary key (id, chat_date),
      constraint fk_ai_chat_messages_student foreign key (student_id, institution_id)
        references students (id, institution_id) on delete restrict,
      constraint ck_ai_chat_messages_sender check (sender in (1, 2)),
      constraint ck_ai_chat_messages_content check (btrim(content) <> '' and char_length(content) <= 4000),
      constraint ck_ai_chat_messages_tokens check (
        (input_tokens is null or input_tokens >= 0) and (output_tokens is null or output_tokens >= 0)
      )
    ) partition by range (chat_date)
  `.execute(db);
  await sql`
    create index ix_ai_chat_messages_conversation on ai_chat_messages (student_id, user_id, created_at)
  `.execute(db);
  await sql`alter table ai_chat_messages enable row level security`.execute(db);
  await sql`alter table ai_chat_messages force row level security`.execute(db);
  // A parent's request names the child it is about (`app.child_ids`) and no Society or Institution (ChildAccess), so a
  // parent's rows are matched by the person and the child.
  const own = `user_id = app_current_person_id() and student_id = any (app_current_child_ids())`;
  await sql
    .raw(`create policy ai_chat_messages_select on ai_chat_messages for select using (${own})`)
    .execute(db);
  await sql
    .raw(
      `create policy ai_chat_messages_insert on ai_chat_messages for insert
        with check (${own} and ${childsSociety('ai_chat_messages')})`,
    )
    .execute(db);

  await sql`
    create table ai_reports (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      version integer not null default 1,
      society_id uuid not null references societies (id),
      institution_id uuid not null references institutions (id),
      student_id uuid not null,
      reporter_user_id uuid not null references users (id),
      reported_message_id uuid,
      reported_answer text,
      chat_copy jsonb,
      chat_purged_at timestamptz,
      reason smallint not null,
      comment varchar(1000),
      report_status smallint not null default 1,
      resolution_note varchar(2000),
      status_changed_at timestamptz,
      status_changed_by uuid references users (id),
      constraint fk_ai_reports_student foreign key (student_id, institution_id)
        references students (id, institution_id) on delete restrict,
      constraint ck_ai_reports_reason check (reason between 1 and 3),
      constraint ck_ai_reports_status check (report_status between 1 and 3),
      constraint ck_ai_reports_comment check (reason <> 3 or (comment is not null and btrim(comment) <> '')),
      constraint ck_ai_reports_note check (
        report_status <> 3 or (resolution_note is not null and btrim(resolution_note) <> '')
      )
    )
  `.execute(db);
  await sql`
    create trigger trg_ai_reports_updated_at before update on ai_reports
      for each row execute function set_updated_at()
  `.execute(db);
  await sql`
    create unique index uq_ai_reports_message on ai_reports (reporter_user_id, reported_message_id)
      where reported_message_id is not null
  `.execute(db);
  await sql`
    create index ix_ai_reports_status_created on ai_reports (report_status, created_at desc, id desc)
  `.execute(db);
  await sql`
    create index ix_ai_reports_institution_created on ai_reports (institution_id, created_at desc, id desc)
  `.execute(db);
  await sql`
    create index ix_ai_reports_society_created on ai_reports (society_id, created_at desc, id desc)
  `.execute(db);
  await sql`alter table ai_reports enable row level security`.execute(db);
  await sql`alter table ai_reports force row level security`.execute(db);
  // The parent who received the answer writes and reads their own report, by person and child as in the chat; an Owner
  // or Admin reads their scope; Super Admin reads all and alone changes it (PRD decision 22).
  const reporter = `reporter_user_id = app_current_person_id() and student_id = any (app_current_child_ids())`;
  await sql
    .raw(
      `create policy ai_reports_insert on ai_reports for insert
        with check (${reporter} and ${childsSociety('ai_reports')})`,
    )
    .execute(db);
  await sql
    .raw(`create policy ai_reports_select_reporter on ai_reports for select using (${reporter})`)
    .execute(db);
  await sql`
    create policy ai_reports_select_scope on ai_reports for select
      using (
        society_id = app_current_society_id()
        and (
          app_current_role_code() = 2
          or (app_current_role_code() = 3 and institution_id = any (app_current_institution_ids()))
        )
      )
  `.execute(db);
  await sql`create policy ai_reports_select_platform on ai_reports for select using (app_is_super_admin())`.execute(
    db,
  );
  await sql`
    create policy ai_reports_update_platform on ai_reports for update
      using (app_is_super_admin()) with check (app_is_super_admin())
  `.execute(db);

  await sql`
    create table ai_usage_daily (
      usage_date date not null,
      institution_id uuid not null references institutions (id),
      society_id uuid not null references societies (id),
      question_count integer not null default 0,
      input_tokens bigint not null default 0,
      output_tokens bigint not null default 0,
      estimated_cost_inr numeric(12, 4) not null default 0,
      constraint pk_ai_usage_daily primary key (usage_date, institution_id),
      constraint ck_ai_usage_daily_counts check (
        question_count >= 0 and input_tokens >= 0 and output_tokens >= 0 and estimated_cost_inr >= 0
      )
    )
  `.execute(db);
  await sql`create index ix_ai_usage_daily_society_date on ai_usage_daily (society_id, usage_date)`.execute(
    db,
  );
  await sql`alter table ai_usage_daily enable row level security`.execute(db);
  await sql`alter table ai_usage_daily force row level security`.execute(db);
  const usageScope = `society_id = app_current_society_id() and institution_id = any (app_current_institution_ids())`;
  await sql
    .raw(`create policy ai_usage_daily_select on ai_usage_daily for select using (${usageScope})`)
    .execute(db);
  await sql
    .raw(
      `create policy ai_usage_daily_insert on ai_usage_daily for insert with check (${usageScope})`,
    )
    .execute(db);
  await sql
    .raw(
      `create policy ai_usage_daily_update on ai_usage_daily for update using (${usageScope}) with check (${usageScope})`,
    )
    .execute(db);
  await sql`create policy ai_usage_daily_select_platform on ai_usage_daily for select using (app_is_super_admin())`.execute(
    db,
  );

  await sql`
    create table ai_usage_events (
      id uuid not null default gen_random_uuid(),
      created_at timestamptz not null default now(),
      society_id uuid not null references societies (id),
      institution_id uuid not null references institutions (id),
      student_id uuid not null,
      user_id uuid not null references users (id),
      model varchar(60) not null,
      prompt_version smallint not null,
      input_tokens integer not null default 0,
      output_tokens integer not null default 0,
      estimated_cost_inr numeric(12, 6) not null default 0,
      call_outcome smallint not null,
      constraint pk_ai_usage_events primary key (id, created_at),
      constraint fk_ai_usage_events_student foreign key (student_id, institution_id)
        references students (id, institution_id) on delete restrict,
      constraint ck_ai_usage_events_outcome check (call_outcome between 1 and 3),
      constraint ck_ai_usage_events_counts check (
        input_tokens >= 0 and output_tokens >= 0 and estimated_cost_inr >= 0
      )
    ) partition by range (created_at)
  `.execute(db);
  await sql`
    create index ix_ai_usage_events_institution_created on ai_usage_events (institution_id, created_at desc)
  `.execute(db);
  await sql`
    create index ix_ai_usage_events_student_created on ai_usage_events (student_id, created_at desc)
  `.execute(db);
  await sql`alter table ai_usage_events enable row level security`.execute(db);
  await sql`alter table ai_usage_events force row level security`.execute(db);
  await sql`
    create policy ai_usage_events_insert on ai_usage_events for insert
      with check (society_id = app_current_society_id() and user_id = app_current_person_id())
  `.execute(db);
  await sql`create policy ai_usage_events_select_platform on ai_usage_events for select using (app_is_super_admin())`.execute(
    db,
  );

  await sql`
    create table ai_institution_settings (
      institution_id uuid primary key references institutions (id),
      society_id uuid not null references societies (id),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      version integer not null default 1,
      ai_enabled boolean not null default true,
      monthly_question_cap integer,
      constraint ck_ai_institution_settings_cap check (
        monthly_question_cap is null or monthly_question_cap between 0 and 1000000
      )
    )
  `.execute(db);
  await sql`
    create trigger trg_ai_institution_settings_updated_at before update on ai_institution_settings
      for each row execute function set_updated_at()
  `.execute(db);
  await sql`alter table ai_institution_settings enable row level security`.execute(db);
  await sql`alter table ai_institution_settings force row level security`.execute(db);
  // The chat reads the settings of the child's Institution; only Super Admin writes them.
  await sql`
    create policy ai_institution_settings_select on ai_institution_settings for select
      using (society_id = app_current_society_id() and institution_id = any (app_current_institution_ids()))
  `.execute(db);
  await sql`
    create policy ai_institution_settings_select_platform on ai_institution_settings for select
      using (app_is_super_admin())
  `.execute(db);
  await sql`
    create policy ai_institution_settings_insert on ai_institution_settings for insert
      with check (app_is_super_admin())
  `.execute(db);
  await sql`
    create policy ai_institution_settings_update on ai_institution_settings for update
      using (app_is_super_admin()) with check (app_is_super_admin())
  `.execute(db);

  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke all on table ai_chat_messages, ai_reports, ai_usage_daily, ai_usage_events, ai_institution_settings
          from erp_app;
        grant select, insert on table ai_chat_messages to erp_app;
        grant select, insert, update on table ai_reports to erp_app;
        -- The usage is written only through ai_record_call, so nobody can lower it or file it under another school.
        grant select on table ai_usage_daily, ai_usage_events to erp_app;
        grant select, insert, update on table ai_institution_settings to erp_app;
      end if;
    end;
    $$
  `.execute(db);

  // The one way a call is written to the usage tables. It runs as the owner (the way `app_children` does), so the app
  // role needs no right to write them; it takes the school from the child, and only for a child of the caller.
  await sql`
    create function ai_record_call(
      p_student_id uuid, p_usage_date date, p_model varchar, p_prompt_version smallint,
      p_input_tokens integer, p_output_tokens integer, p_cost_inr numeric, p_outcome smallint,
      p_at timestamptz
    ) returns void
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
    begin
      if app_current_role_code() is distinct from 5 or caller is null
         or p_student_id is null or p_student_id <> all (app_current_child_ids()) then
        raise exception 'the call is not about a child of the caller' using errcode = '42501';
      end if;
      select st.society_id, st.institution_id into child from students st where st.id = p_student_id;
      if not found then
        raise exception 'the call is not about a child of the caller' using errcode = '42501';
      end if;
      perform set_config('app.role_code', '1', true);
      perform set_config('app.society_id', child.society_id::text, true);
      perform set_config('app.institution_ids', child.institution_id::text, true);
      insert into ai_usage_events
        (created_at, society_id, institution_id, student_id, user_id, model, prompt_version, input_tokens,
         output_tokens, estimated_cost_inr, call_outcome)
      values (coalesce(p_at, now()), child.society_id, child.institution_id, p_student_id, caller, p_model,
        p_prompt_version, p_input_tokens, p_output_tokens, p_cost_inr, p_outcome);
      -- Only an answered question counts towards the day and the month.
      insert into ai_usage_daily
        (usage_date, institution_id, society_id, question_count, input_tokens, output_tokens, estimated_cost_inr)
      values (p_usage_date, child.institution_id, child.society_id, case when p_outcome = 1 then 1 else 0 end,
        p_input_tokens, p_output_tokens, p_cost_inr)
      on conflict (usage_date, institution_id) do update set
        question_count = ai_usage_daily.question_count + excluded.question_count,
        input_tokens = ai_usage_daily.input_tokens + excluded.input_tokens,
        output_tokens = ai_usage_daily.output_tokens + excluded.output_tokens,
        estimated_cost_inr = ai_usage_daily.estimated_cost_inr + excluded.estimated_cost_inr;
      perform set_config('app.role_code', coalesce(caller_role, ''), true);
      perform set_config('app.society_id', coalesce(caller_society, ''), true);
      perform set_config('app.institution_ids', coalesce(caller_institutions, ''), true);
    end;
    $$
  `.execute(db);
  await sql`
    revoke all on function ai_record_call(uuid, date, varchar, smallint, integer, integer, numeric, smallint, timestamptz)
      from public
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant execute on function ai_record_call(uuid, date, varchar, smallint, integer, integer, numeric, smallint, timestamptz)
          to erp_app;
      end if;
    end;
    $$
  `.execute(db);

  // How many questions were answered about a child on an India day, by every guardian: the daily limit is the child's
  // (PRD 7.15), while a parent reads only their own chat. Read from the usage log as the platform, for a child of the
  // caller only, and it returns the number alone.
  await sql`
    create function ai_questions_today(p_student_id uuid, p_chat_date date) returns integer
    language plpgsql
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
    declare
      caller_role text := current_setting('app.role_code', true);
      answered integer;
    begin
      if app_current_role_code() is distinct from 5 or app_current_person_id() is null
         or p_student_id is null or p_student_id <> all (app_current_child_ids()) then
        raise exception 'the question is not about a child of the caller' using errcode = '42501';
      end if;
      perform set_config('app.role_code', '1', true);
      select count(*)::integer into answered
      from ai_usage_events e
      where e.student_id = p_student_id and e.call_outcome = 1
        and e.created_at >= (p_chat_date::timestamp at time zone 'Asia/Kolkata')
        and e.created_at < ((p_chat_date + 1)::timestamp at time zone 'Asia/Kolkata');
      perform set_config('app.role_code', coalesce(caller_role, ''), true);
      return answered;
    end;
    $$
  `.execute(db);
  await sql`revoke all on function ai_questions_today(uuid, date) from public`.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant execute on function ai_questions_today(uuid, date) to erp_app;
      end if;
    end;
    $$
  `.execute(db);

  await sql`create schema if not exists maintenance`.execute(db);
  await sql`
    create function maintenance.ensure_ai_chat_partitions(first_day date, days_ahead integer)
      returns integer
    language plpgsql
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      day_start date;
      part_name text;
      made integer := 0;
    begin
      if days_ahead < 0 or days_ahead > 31 then
        raise exception 'days_ahead must be between 0 and 31';
      end if;
      for i in 0..days_ahead loop
        day_start := first_day + i;
        part_name := format('ai_chat_messages_%s', to_char(day_start, 'YYYY_MM_DD'));
        if to_regclass(format('public.%I', part_name)) is null then
          execute format(
            'create table public.%I partition of public.ai_chat_messages for values from (%L) to (%L)',
            part_name, day_start, day_start + 1
          );
          if exists (select 1 from pg_roles where rolname = 'erp_app') then
            execute format('revoke all on table public.%I from erp_app', part_name);
          end if;
          made := made + 1;
        end if;
      end loop;
      return made;
    end;
    $$
  `.execute(db);
  await sql`
    create function maintenance.drop_ai_chat_partitions_before(p_day date)
      returns integer
    language plpgsql
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      part record;
      part_day date;
      dropped integer := 0;
    begin
      -- Today's chat is never dropped, whatever the caller asks: the cutoff is at most today in India.
      if p_day is null or p_day > (now() at time zone 'Asia/Kolkata')::date then
        raise exception 'p_day must not be after today';
      end if;
      for part in
        select c.relname::text as name
        from pg_inherits i
        join pg_class c on c.oid = i.inhrelid
        where i.inhparent = 'public.ai_chat_messages'::regclass
        order by c.relname
      loop
        if part.name ~ '^ai_chat_messages_[0-9]{4}_[0-9]{2}_[0-9]{2}$' then
          part_day := to_date(substr(part.name, 18), 'YYYY_MM_DD');
          if part_day < p_day then
            execute format('drop table public.%I', part.name);
            dropped := dropped + 1;
          end if;
        end if;
      end loop;
      return dropped;
    end;
    $$
  `.execute(db);
  await sql`
    create function maintenance.ensure_ai_usage_event_partitions(first_month date, months_ahead integer)
      returns integer
    language plpgsql
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      month_start date;
      part_name text;
      made integer := 0;
    begin
      if months_ahead < 0 or months_ahead > 24 then
        raise exception 'months_ahead must be between 0 and 24';
      end if;
      for i in 0..months_ahead loop
        month_start := (date_trunc('month', first_month) + make_interval(months => i))::date;
        part_name := format('ai_usage_events_%s', to_char(month_start, 'YYYY_MM'));
        if to_regclass(format('public.%I', part_name)) is null then
          execute format(
            'create table public.%I partition of public.ai_usage_events for values from (%L) to (%L)',
            part_name,
            (to_char(month_start, 'YYYY-MM-DD') || ' 00:00:00+00')::timestamptz,
            (to_char((month_start + interval '1 month')::date, 'YYYY-MM-DD') || ' 00:00:00+00')::timestamptz
          );
          if exists (select 1 from pg_roles where rolname = 'erp_app') then
            execute format('revoke all on table public.%I from erp_app', part_name);
          end if;
          made := made + 1;
        end if;
      end loop;
      return made;
    end;
    $$
  `.execute(db);
  await sql`
    create function maintenance.drop_ai_usage_event_partitions(p_keep_months integer)
      returns integer
    language plpgsql
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
    declare
      part record;
      month_end date;
      dropped integer := 0;
    begin
      if p_keep_months < 13 then
        raise exception 'p_keep_months must be at least 13';
      end if;
      for part in
        select c.relname::text as name
        from pg_inherits i
        join pg_class c on c.oid = i.inhrelid
        where i.inhparent = 'public.ai_usage_events'::regclass
        order by c.relname
      loop
        if part.name ~ '^ai_usage_events_[0-9]{4}_[0-9]{2}$' then
          month_end := (to_date(substr(part.name, 17), 'YYYY_MM') + interval '1 month')::date;
          if month_end <= (now() - make_interval(months => p_keep_months))::date then
            execute format('drop table public.%I', part.name);
            dropped := dropped + 1;
          end if;
        end if;
      end loop;
      return dropped;
    end;
    $$
  `.execute(db);
  for (const signature of [
    'maintenance.ensure_ai_chat_partitions(date, integer)',
    'maintenance.drop_ai_chat_partitions_before(date)',
    'maintenance.ensure_ai_usage_event_partitions(date, integer)',
    'maintenance.drop_ai_usage_event_partitions(integer)',
  ]) {
    await sql`revoke all on function ${sql.raw(signature)} from public`.execute(db);
    await sql`
      do $$
      begin
        if exists (select 1 from pg_roles where rolname = 'erp_app') then
          grant usage on schema maintenance to erp_app;
          grant execute on function ${sql.raw(signature)} to erp_app;
        end if;
      end;
      $$
    `.execute(db);
  }

  // Today and the three days after it (India time), and this month and the next three.
  await sql`
    select maintenance.ensure_ai_chat_partitions((now() at time zone 'Asia/Kolkata')::date, 3)
  `.execute(db);
  await sql`select maintenance.ensure_ai_usage_event_partitions(current_date, 3)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): reports and the usage log are records.
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing to drop the AI tables in production: they hold reports and the usage log',
    );
  }
  await sql`
    drop function if exists ai_record_call(uuid, date, varchar, smallint, integer, integer, numeric, smallint, timestamptz)
  `.execute(db);
  await sql`drop function if exists ai_questions_today(uuid, date)`.execute(db);
  await sql`drop function if exists maintenance.drop_ai_usage_event_partitions(integer)`.execute(
    db,
  );
  await sql`drop function if exists maintenance.ensure_ai_usage_event_partitions(date, integer)`.execute(
    db,
  );
  await sql`drop function if exists maintenance.drop_ai_chat_partitions_before(date)`.execute(db);
  await sql`drop function if exists maintenance.ensure_ai_chat_partitions(date, integer)`.execute(
    db,
  );
  await sql`drop table if exists ai_institution_settings`.execute(db);
  await sql`drop table if exists ai_usage_events`.execute(db);
  await sql`drop table if exists ai_usage_daily`.execute(db);
  await sql`drop table if exists ai_reports`.execute(db);
  await sql`drop table if exists ai_chat_messages`.execute(db);
}
