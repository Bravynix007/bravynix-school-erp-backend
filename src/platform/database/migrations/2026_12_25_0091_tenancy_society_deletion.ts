import { sql, type Kysely } from 'kysely';

/**
 * Tenancy: the permanent deletion of a departed Society, 30 days after the Super Admin schedules it (PRD 9.10,
 * DDD 14.4, API design 10.4m, owner decision of 25 Dec 2026).
 *
 * `societies` carries the state of a deletion, and `institutions.deleted_at` marks the tombstones it leaves. The app
 * role may not delete the rows of a school and the audit log refuses deletes, so the worker's purge job calls the
 * `maintenance` functions below. They run as the table owner, whom forced row-level security binds, and do nothing
 * unless the Society is marked Deleting and its due date has passed. Each sets `app.purge_society_id` for its own
 * transaction, and the `_purger` policies let the owner reach that Society's rows and no other's.
 *
 * The policies read the purge's settings in a subquery, so once a statement and not once a row.
 *
 * The functions keep `public` on their search path: the policies of some tables call `app_is_super_admin()`, which
 * looks `app_current_role_code()` up by name.
 *
 * A new table with a `society_id` or `institution_id` needs a `_purger` policy of its own and a purge rule beside its
 * export entry; an integration test fails without them.
 */

/** The tables with `society_id` whose rows a purge deletes, and `audit_logs`, of which it deletes the school's. */
const PURGED_BY_SOCIETY = [
  'academic_years',
  'access_blocks',
  'ad_banners',
  'admission_enquiries',
  'ai_cap_notices',
  'ai_chat_messages',
  'ai_institution_settings',
  'ai_question_reservations',
  'ai_reports',
  'ai_usage_daily',
  'ai_usage_events',
  'announcements',
  'attendance_sessions',
  'audit_logs',
  'class_teacher_assignments',
  'classes',
  'diary_entries',
  'documents',
  'event_holiday_classes',
  'events',
  'exam_papers',
  'exams',
  'export_runs',
  'fee_receipts',
  'fee_structure_categories',
  'fee_structure_instalments',
  'fee_structures',
  'files',
  'grade_bands',
  'import_runs',
  'inbox_items',
  'institution_class_categories',
  'jobs',
  'marks_sheet_lines',
  'marks_sheets',
  'number_sequences',
  'published_results',
  'result_publications',
  'sections',
  'staff_educations',
  'staff_emergency_contacts',
  'staff_identities',
  'staff_institutions',
  'staff_members',
  'staff_subjects',
  'student_achievements',
  'student_enrolments',
  'student_fee_account_lines',
  'student_fee_accounts',
  'student_fee_instalments',
  'student_guardians',
  'student_identities',
  'student_section_placements',
  'students',
  'subjects',
  'teaching_assignments',
  'time_slots',
  'timetable_entries',
] as const;

/** A person's own tables, cleared when their account is anonymised. */
const PURGED_BY_ACCOUNT = [
  'checklists',
  'inbox_items',
  'notification_preferences',
  'personal_notes',
] as const;

/**
 * The child side of every foreign key into a table a purge deletes from. Without an index, each row deleted scans the
 * child table, other Societies' rows included, and a batch runs past the statement timeout. A new such key needs one
 * too; an integration test fails without it.
 */
const PURGE_KEY_INDEXES: readonly (readonly [table: string, column: string])[] = [
  ['admission_enquiries', 'academic_year_id'],
  ['admission_enquiries', 'admission_for_class_id'],
  ['admission_enquiries', 'assigned_staff_member_id'],
  ['ai_reports', 'student_id'],
  ['announcements', 'target_section_id'],
  ['announcements', 'target_staff_member_id'],
  ['announcements', 'target_student_id'],
  ['attendance_sessions', 'academic_year_id'],
  ['attendance_sessions', 'section_id'],
  ['attendance_sessions', 'subject_id'],
  ['attendance_sessions', 'taken_by_staff_member_id'],
  ['attendance_sessions', 'time_slot_id'],
  ['class_teacher_assignments', 'academic_year_id'],
  ['class_teacher_assignments', 'section_id'],
  ['class_teacher_assignments', 'staff_member_id'],
  ['classes', 'class_category_id'],
  ['diary_entries', 'academic_year_id'],
  ['diary_entries', 'section_id'],
  ['diary_entries', 'staff_member_id'],
  ['diary_entries', 'subject_id'],
  ['documents', 'staff_member_id'],
  ['documents', 'student_id'],
  ['exam_papers', 'exam_id'],
  ['exam_papers', 'invigilator_staff_member_id'],
  ['exam_papers', 'section_id'],
  ['exam_papers', 'subject_id'],
  ['exam_papers', 'subject_teacher_staff_member_id'],
  ['exams', 'academic_year_id'],
  ['export_runs', 'file_id'],
  ['fee_receipts', 'proof_file_id'],
  ['fee_receipts', 'receipt_pdf_file_id'],
  ['fee_structure_categories', 'fee_structure_id'],
  ['fee_structures', 'academic_year_id'],
  ['fee_structures', 'class_id'],
  ['fee_structures', 'section_id'],
  ['import_runs', 'academic_year_id'],
  ['import_runs', 'file_id'],
  ['institutions', 'logo_file_id'],
  ['marks_sheets', 'entered_by_staff_member_id'],
  ['marks_sheets', 'exam_paper_id'],
  ['result_publications', 'exam_id'],
  ['result_publications', 'section_id'],
  ['sections', 'class_id'],
  ['societies', 'logo_file_id'],
  ['student_achievements', 'awarded_by_staff_member_id'],
  ['student_achievements', 'student_enrolment_id'],
  ['student_enrolments', 'academic_year_id'],
  ['student_enrolments', 'class_id'],
  ['student_fee_account_lines', 'fee_structure_category_id'],
  ['student_guardians', 'student_id'],
  ['teaching_assignments', 'academic_year_id'],
  ['teaching_assignments', 'section_id'],
  ['teaching_assignments', 'staff_member_id'],
  ['teaching_assignments', 'subject_id'],
  ['time_slots', 'academic_year_id'],
  ['timetable_entries', 'academic_year_id'],
  ['timetable_entries', 'section_id'],
  ['timetable_entries', 'staff_member_id'],
  ['timetable_entries', 'subject_id'],
  ['timetable_entries', 'time_slot_id'],
];

const keyIndexName = (table: string, column: string): string => `ix_${table}_${column}_key`;

/** An account's own audit entries, which belong to no Society: what it did, and what was done to it. */
const ACCOUNT_LOG_ENTRY = `society_id is null and (
       actor_user_id = any((select maintenance.purge_account_ids())::uuid[])
       or (entity_type = 'user' and entity_id = any((select maintenance.purge_account_ids())::uuid[])))`;

/** A policy that names the role that owns the tables, which the forced policies bind too. */
async function ownerPolicy(
  db: Kysely<unknown>,
  policy: string,
  table: string,
  clause: string,
): Promise<void> {
  await sql`
    do $$
    begin
      execute format(
        ${sql.lit(`create policy ${policy} on public.${table} ${clause}`)},
        current_user
      );
    end;
    $$
  `.execute(db);
}

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table societies
      add column deletion_status smallint not null default 0,
      add column deletion_due_at timestamptz,
      add column deletion_scheduled_at timestamptz,
      add column deletion_scheduled_by uuid references users (id),
      add column deletion_reminded_at timestamptz,
      add column purge_started_at timestamptz,
      add column purge_steps_done smallint not null default 0,
      add column purge_counts jsonb not null default '{}',
      add column deletion_notice_emails text[],
      add column deleted_at timestamptz,
      add constraint ck_societies_deletion_status check (deletion_status in (0, 1, 2, 3)),
      add constraint ck_societies_deletion_deactivated check (deletion_status = 0 or status = 0),
      add constraint ck_societies_deletion_schedule check (
        (deletion_status = 0) = (deletion_due_at is null)
        and (deletion_status = 0) = (deletion_scheduled_at is null)
        and (deletion_status = 0) = (deletion_scheduled_by is null)
      ),
      add constraint ck_societies_deletion_started
        check ((deletion_status >= 2) = (purge_started_at is not null)),
      add constraint ck_societies_deleted check ((deletion_status = 3) = (deleted_at is not null)),
      add constraint ck_societies_deletion_notice
        check (deletion_notice_emails is null or deletion_status = 2)
  `.execute(db);
  await sql`alter table institutions add column deleted_at timestamptz`.execute(db);

  // What the running purge is allowed to reach; empty outside the functions below.
  await sql`
    create function maintenance.purge_society_id() returns uuid
    language sql stable as $$
      select nullif(current_setting('app.purge_society_id', true), '')::uuid
    $$
  `.execute(db);
  await sql`
    create function maintenance.purge_account_ids() returns uuid[]
    language sql stable as $$
      select string_to_array(nullif(current_setting('app.purge_account_ids', true), ''), ',')::uuid[]
    $$
  `.execute(db);
  // The one guard of every destructive function: the Society is being deleted and its wait is over.
  await sql`
    create function maintenance.enter_society_purge(p_society_id uuid) returns void
    language plpgsql as $$
    begin
      if not exists (
        select 1 from public.societies s
         where s.id = p_society_id and s.deletion_status = 2 and s.deletion_due_at <= now()
      ) then
        raise exception 'Society % is not being deleted', p_society_id using errcode = '42501';
      end if;
      perform set_config('app.purge_society_id', p_society_id::text, true);
    end;
    $$
  `.execute(db);
  await sql`revoke all on function maintenance.enter_society_purge(uuid) from public`.execute(db);

  for (const table of PURGED_BY_SOCIETY) {
    await ownerPolicy(
      db,
      `${table}_purger`,
      table,
      'for all to %I using (society_id = (select maintenance.purge_society_id())) with check (false)',
    );
  }
  // The marks of attendance name their Institution only.
  await ownerPolicy(
    db,
    'attendance_exceptions_purger',
    'attendance_exceptions',
    `for all to %I using (exists (
       select 1 from public.institutions i
        where i.id = attendance_exceptions.institution_id
          and i.society_id = (select maintenance.purge_society_id())
     )) with check (false)`,
  );
  for (const table of PURGED_BY_ACCOUNT) {
    await ownerPolicy(
      db,
      `${table}_purger_account`,
      table,
      'for all to %I using (user_id = any((select maintenance.purge_account_ids())::uuid[])) with check (false)',
    );
  }
  await ownerPolicy(
    db,
    'audit_logs_purger_account',
    'audit_logs',
    `for all to %I using (${ACCOUNT_LOG_ENTRY}) with check (false)`,
  );
  // Whether a person also belongs to another Society is read from every Society's guardian links.
  await ownerPolicy(
    db,
    'student_guardians_sweeper_select',
    'student_guardians',
    'for select to %I using (true)',
  );

  // The audit log stays append-only but for the entries of a Society being deleted, and of the accounts that go with
  // it. The account IDs are searched as text: parsing the list for each row deleted costs too much.
  await sql`
    create or replace function audit_logs_reject_change() returns trigger
    language plpgsql as $$
    declare
      v_accounts text;
    begin
      if tg_op = 'DELETE' then
        if old.society_id = maintenance.purge_society_id() then
          return old;
        end if;
        v_accounts := current_setting('app.purge_account_ids', true);
        if old.society_id is null
           and (strpos(v_accounts, old.actor_user_id::text) > 0
                or (old.entity_type = 'user' and strpos(v_accounts, old.entity_id::text) > 0)) then
          return old;
        end if;
      end if;
      raise exception 'audit_logs is append-only' using errcode = '42501';
    end;
    $$
  `.execute(db);

  for (const [table, column] of PURGE_KEY_INDEXES) {
    await sql`
      create index ${sql.id(keyIndexName(table, column))} on ${sql.table(table)} (${sql.id(column)})
       where ${sql.id(column)} is not null
    `.execute(db);
  }

  // Every account the Society has a grant, a staff record or a guardian link for.
  await sql`
    create function maintenance.society_account_ids(p_society_id uuid) returns setof uuid
    language sql stable as $$
      select r.user_id from public.role_assignments r where r.society_id = p_society_id
      union
      select m.user_id from public.staff_members m where m.society_id = p_society_id
      union
      select g.user_id from public.student_guardians g
       where g.society_id = p_society_id and g.user_id is not null
    $$
  `.execute(db);
  // Why an account of the Society stays when it goes: 1 a platform administrator, 2 it also belongs to another
  // Society; null means the account goes with it. A Society that is itself being deleted is not one to stay for.
  await sql`
    create function maintenance.account_kept_reason(p_user_id uuid, p_society_id uuid) returns smallint
    language sql stable as $$
      select (case
        when exists (select 1 from public.role_assignments r
                      where r.user_id = p_user_id and r.role_code = 1) then 1
        when exists (
          select 1
            from (select r.society_id from public.role_assignments r where r.user_id = p_user_id
                  union all
                  select m.society_id from public.staff_members m where m.user_id = p_user_id
                  union all
                  select g.society_id from public.student_guardians g where g.user_id = p_user_id) k
            join public.societies s on s.id = k.society_id
           where s.id <> p_society_id and s.deletion_status < 2
        ) then 2
      end)::smallint
    $$
  `.execute(db);
  await sql`
    create function maintenance.society_accounts(p_society_id uuid)
    returns table (user_id uuid, kept_reason smallint)
    language sql stable
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
      select l.user_id, maintenance.account_kept_reason(l.user_id, p_society_id)
        from maintenance.society_account_ids(p_society_id) l(user_id)
    $$
  `.execute(db);

  // What a deletion would remove from each Institution, for the Super Admin to read before scheduling it.
  await sql`
    create function maintenance.society_contents(p_society_id uuid)
    returns table (institution_id uuid, students integer, staff integer, guardians integer,
                   files integer, file_bytes bigint)
    language sql stable
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
      select i.id,
             (select count(*)::integer from public.students s where s.institution_id = i.id),
             (select count(*)::integer from public.staff_members m
               where m.home_institution_id = i.id),
             (select count(distinct coalesce(g.user_id, g.id))::integer
                from public.student_guardians g where g.institution_id = i.id),
             (select count(*)::integer from public.files f
               where f.institution_id = i.id and f.file_status <> 4),
             (select coalesce(sum(f.size_bytes), 0)::bigint from public.files f
               where f.institution_id = i.id and f.file_status <> 4)
        from public.institutions i
       where i.society_id = p_society_id
    $$
  `.execute(db);

  // The files whose objects are still to be removed.
  await sql`
    create function maintenance.society_files(p_society_id uuid, p_limit integer)
    returns table (id uuid, object_key varchar)
    language plpgsql
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
    begin
      perform maintenance.enter_society_purge(p_society_id);
      return query
        select f.id, f.object_key
          from public.files f
         where f.society_id = p_society_id and f.file_status <> 4
         order by f.id
         limit p_limit;
    end;
    $$
  `.execute(db);

  // Marks files Deleted once their objects are gone, whatever they were: the Society's records go with them. The
  // sweep's own function marks only a file whose time to be deleted has come.
  await sql`
    create function maintenance.settle_society_files(p_society_id uuid, p_ids uuid[]) returns integer
    language plpgsql
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
    declare
      v_count integer;
    begin
      perform maintenance.enter_society_purge(p_society_id);
      update public.files
         set file_status = 4, deleted_at = coalesce(deleted_at, now())
       where society_id = p_society_id and id = any(p_ids) and file_status <> 4;
      get diagnostics v_count = row_count;
      return v_count;
    end;
    $$
  `.execute(db);

  // The next accounts that go with the Society and are not yet anonymised. The candidates are put in order first, so
  // that why one stays is asked only of as many as it takes to fill the batch.
  await sql`
    create function maintenance.next_society_accounts(p_society_id uuid, p_limit integer)
    returns uuid[]
    language sql stable as $$
      select array(
        select c.user_id
          from (select u.id as user_id
                  from maintenance.society_account_ids(p_society_id) l(user_id)
                  join public.users u on u.id = l.user_id
                 where u.email <> 'erased-' || u.id || '@invalid'
                 order by u.id
                offset 0) c
         where maintenance.account_kept_reason(c.user_id, p_society_id) is null
         limit p_limit
      )
    $$
  `.execute(db);
  for (const helper of [
    'society_account_ids(uuid)',
    'account_kept_reason(uuid, uuid)',
    'next_society_accounts(uuid, integer)',
  ]) {
    await sql`revoke all on function ${sql.raw(`maintenance.${helper}`)} from public`.execute(db);
  }

  // Deletes up to p_limit of the audit entries of the next p_accounts accounts that belong to no Society: their
  // sign-ins and the like, which hold their name and address. Called until it answers less, before they are ended.
  await sql`
    create function maintenance.purge_society_account_log(p_society_id uuid, p_accounts integer, p_limit integer)
    returns integer
    language plpgsql
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
    declare
      v_accounts uuid[];
      v_count integer;
    begin
      perform maintenance.enter_society_purge(p_society_id);
      v_accounts := maintenance.next_society_accounts(p_society_id, p_accounts);
      perform set_config('app.purge_account_ids', array_to_string(v_accounts, ','), true);
      delete from public.audit_logs
       where (tableoid, ctid) in (
         select l.tableoid, l.ctid from public.audit_logs l
          where l.society_id is null
            and (l.actor_user_id = any(v_accounts)
                 or (l.entity_type = 'user' and l.entity_id = any(v_accounts)))
          limit p_limit
       );
      get diagnostics v_count = row_count;
      return v_count;
    end;
    $$
  `.execute(db);

  // Ends up to p_limit of the accounts that go with the Society (DDD 14.3): the row stays for the records that name
  // it, with nothing of the person left on it. Answers how many rows of each table it removed, for the purge's counts,
  // and under `accounts` how many it anonymised; fewer than p_limit of those means all are.
  await sql`
    create function maintenance.purge_society_accounts(p_society_id uuid, p_limit integer) returns jsonb
    language plpgsql
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
    declare
      v_accounts uuid[];
      v_sessions uuid[];
      v_table text;
      v_count integer;
      v_removed jsonb := '{}';
    begin
      perform maintenance.enter_society_purge(p_society_id);
      v_accounts := maintenance.next_society_accounts(p_society_id, p_limit);
      perform set_config('app.purge_account_ids', array_to_string(v_accounts, ','), true);
      -- Theirs and, with the last of them, those of people who stay but had this Society selected: they sign in again.
      v_sessions := array(
        select s.id from public.auth_sessions s where s.user_id = any(v_accounts)
        union
        select s.id from public.auth_sessions s
         where cardinality(v_accounts) < p_limit and s.active_society_id = p_society_id
      );
      -- Devices before their sessions, which would take them uncounted.
      delete from public.push_devices where session_id = any(v_sessions);
      get diagnostics v_count = row_count;
      v_removed := v_removed || jsonb_build_object('push_devices', v_count);
      delete from public.auth_sessions where id = any(v_sessions);
      get diagnostics v_count = row_count;
      v_removed := v_removed || jsonb_build_object('auth_sessions', v_count);
      foreach v_table in array array[
        'otp_challenges', 'idempotency_keys', 'notification_preferences', 'personal_notes', 'checklists', 'inbox_items'
      ] loop
        execute format('delete from public.%I where user_id = any($1)', v_table) using v_accounts;
        get diagnostics v_count = row_count;
        v_removed := v_removed || jsonb_build_object(v_table, v_count);
      end loop;
      update public.users
         set email = 'erased-' || id || '@invalid', first_name = null, last_name = null,
             country_code = null, phone_number = null, account_status = 0, blocked_at = null,
             blocked_by = null, block_reason = null, locked_until = null, failed_login_count = 0
       where id = any(v_accounts);
      get diagnostics v_count = row_count;
      return v_removed || jsonb_build_object('accounts', v_count);
    end;
    $$
  `.execute(db);

  // Deletes up to p_limit of the Society's rows of one table; the worker calls it until it answers 0, table by table,
  // children before parents. Billing and the tombstones are refused here, whatever is asked.
  await sql`
    create function maintenance.purge_society_rows(p_society_id uuid, p_table text, p_limit integer)
    returns integer
    language plpgsql
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
    declare
      v_table regclass := pg_catalog.to_regclass(format('public.%I', p_table));
      v_condition text;
      v_count integer;
    begin
      perform maintenance.enter_society_purge(p_society_id);
      if p_table in ('societies', 'institutions', 'institution_price_rates', 'platform_dues', 'audit_logs')
      then
        raise exception 'The rows of % are not purged', p_table using errcode = '42501';
      end if;
      if exists (select 1 from pg_catalog.pg_attribute a
                  where a.attrelid = v_table and a.attname = 'society_id' and not a.attisdropped) then
        v_condition := 'society_id = $1';
      elsif exists (select 1 from pg_catalog.pg_attribute a
                     where a.attrelid = v_table and a.attname = 'institution_id' and not a.attisdropped) then
        v_condition := 'institution_id in (select i.id from public.institutions i where i.society_id = $1)';
      else
        raise exception 'The table % holds no rows of a Society', p_table using errcode = '22023';
      end if;
      -- The purge's own job is still running.
      if p_table = 'jobs' then
        v_condition := v_condition || ' and kind <> ''society.purge''';
      end if;
      -- tableoid with ctid names one row of a partitioned table too.
      execute format(
        'delete from public.%1$I where %2$s and (tableoid, ctid) in
           (select tableoid, ctid from public.%1$I where %2$s limit $2)',
        p_table, v_condition
      ) using p_society_id, p_limit;
      get diagnostics v_count = row_count;
      return v_count;
    end;
    $$
  `.execute(db);

  // Deletes up to p_limit of the school's audit entries. BravyNix's own stay: those of the kinds named, written by a
  // Super Admin or by the system.
  await sql`
    create function maintenance.purge_society_audit(p_society_id uuid, p_kept_entity_types text[], p_limit integer)
    returns integer
    language plpgsql
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
    declare
      v_count integer;
    begin
      perform maintenance.enter_society_purge(p_society_id);
      delete from public.audit_logs
       where society_id = p_society_id
         and (tableoid, ctid) in (
           select l.tableoid, l.ctid from public.audit_logs l
            where l.society_id = p_society_id
              and not (coalesce(l.entity_type, '') = any(p_kept_entity_types)
                       and coalesce(l.actor_role_code, 1) = 1)
            limit p_limit
         );
      get diagnostics v_count = row_count;
      return v_count;
    end;
    $$
  `.execute(db);

  const functions = [
    'society_accounts(uuid)',
    'society_contents(uuid)',
    'society_files(uuid, integer)',
    'settle_society_files(uuid, uuid[])',
    'purge_society_account_log(uuid, integer, integer)',
    'purge_society_accounts(uuid, integer)',
    'purge_society_rows(uuid, text, integer)',
    'purge_society_audit(uuid, text[], integer)',
  ];
  for (const fn of functions) {
    await sql`revoke all on function ${sql.raw(`maintenance.${fn}`)} from public`.execute(db);
    await sql`
      do $$
      begin
        if exists (select 1 from pg_roles where rolname = 'erp_app') then
          grant execute on function ${sql.raw(`maintenance.${fn}`)} to erp_app;
        end if;
      end;
      $$
    `.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the society deletion in production');
  }
  for (const fn of [
    'purge_society_audit(uuid, text[], integer)',
    'purge_society_rows(uuid, text, integer)',
    'purge_society_accounts(uuid, integer)',
    'purge_society_account_log(uuid, integer, integer)',
    'next_society_accounts(uuid, integer)',
    'account_kept_reason(uuid, uuid)',
    'society_account_ids(uuid)',
    'settle_society_files(uuid, uuid[])',
    'society_files(uuid, integer)',
    'society_contents(uuid)',
    'society_accounts(uuid)',
    'enter_society_purge(uuid)',
  ]) {
    await sql`drop function if exists ${sql.raw(`maintenance.${fn}`)}`.execute(db);
  }
  await sql`
    create or replace function audit_logs_reject_change() returns trigger
    language plpgsql as $$
    begin
      raise exception 'audit_logs is append-only' using errcode = '42501';
    end;
    $$
  `.execute(db);
  await sql`drop policy if exists student_guardians_sweeper_select on student_guardians`.execute(
    db,
  );
  await sql`drop policy if exists audit_logs_purger_account on audit_logs`.execute(db);
  for (const [table, column] of PURGE_KEY_INDEXES) {
    await sql`drop index if exists ${sql.id(keyIndexName(table, column))}`.execute(db);
  }
  for (const table of PURGED_BY_ACCOUNT) {
    await sql`drop policy if exists ${sql.id(`${table}_purger_account`)} on ${sql.table(table)}`.execute(
      db,
    );
  }
  for (const table of [...PURGED_BY_SOCIETY, 'attendance_exceptions']) {
    await sql`drop policy if exists ${sql.id(`${table}_purger`)} on ${sql.table(table)}`.execute(
      db,
    );
  }
  await sql`drop function if exists maintenance.purge_account_ids()`.execute(db);
  await sql`drop function if exists maintenance.purge_society_id()`.execute(db);
  await sql`alter table institutions drop column if exists deleted_at`.execute(db);
  await sql`
    alter table societies
      drop column if exists deletion_status,
      drop column if exists deletion_due_at,
      drop column if exists deletion_scheduled_at,
      drop column if exists deletion_scheduled_by,
      drop column if exists deletion_reminded_at,
      drop column if exists purge_started_at,
      drop column if exists purge_steps_done,
      drop column if exists purge_counts,
      drop column if exists deletion_notice_emails,
      drop column if exists deleted_at
  `.execute(db);
}
