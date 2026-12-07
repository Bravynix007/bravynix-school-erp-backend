import { sql, type Kysely } from 'kysely';

/**
 * Admission enquiries (DDD 9.8, PRD 7.13): `admission_enquiries`.
 *
 * - One row per prospective student of an Institution and academic year. The enquiry number comes from the
 *   Institution's counter (`number_sequences`, type 2) and is unique in the Institution. The class asked for, the
 *   academic year and the Institution are composite keys, so a row cannot name another Institution's class or year, and
 *   the assigned staff member and the converted student cannot be another Society's or Institution's. A converted
 *   student is held only while the status is 5 Admitted, and by one enquiry at most.
 * - Soft delete only (status 0), so the app role has no DELETE right.
 * - Row-level security: an Owner or Admin reads the enquiries of their Institutions; a Teacher or Staff member reads
 *   only those assigned to their own staff record (PRD 7.13). An Owner or an Admin adds and changes them; a Teacher or
 *   Staff member may change the ones assigned to them (the service lets them change status, follow-up date and remarks
 *   only, API design 10.29).
 * - `maintenance.admission_follow_up_institutions(day)` gives the daily reminder sweep the Institutions that have an
 *   open enquiry with an assigned staff member to be followed up on `day`, outside any tenant; the owner role gets a
 *   read policy for it, as for the fee sweep (0067).
 */

// Who is a Teacher or Staff member's own staff record, for the policy of the assigned ones.
const ASSIGNED_TO_ME = sql`
  exists (
    select 1 from staff_members s
    where s.id = admission_enquiries.assigned_staff_member_id
      and s.society_id = admission_enquiries.society_id
      and s.user_id = app_current_person_id()
  )
`;

const IN_MY_INSTITUTIONS = sql`
  admission_enquiries.society_id = app_current_society_id()
  and admission_enquiries.institution_id = any (app_current_institution_ids())
`;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table admission_enquiries (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      version integer not null default 1,
      status smallint not null default 1,
      society_id uuid not null references societies (id) on delete restrict,
      institution_id uuid not null,
      academic_year_id uuid not null,
      enquiry_no varchar(30) not null,
      student_first_name varchar(100) not null,
      student_last_name varchar(100),
      admission_for_class_id uuid not null,
      student_country_code varchar(4) not null,
      student_phone varchar(15) not null,
      email varchar(254) not null,
      gender smallint,
      date_of_birth date,
      father_name varchar(150),
      mother_name varchar(150),
      father_phone varchar(15),
      mother_phone varchar(15),
      alternate_contact_number varchar(15),
      father_occupation varchar(100),
      mother_occupation varchar(100),
      residential_address varchar(1000),
      previous_school_name varchar(200),
      enquiry_source smallint,
      enquiry_source_detail varchar(150),
      enquiry_status smallint not null default 1,
      follow_up_date date,
      remarks varchar(2000),
      assigned_staff_member_id uuid,
      converted_student_id uuid,
      converted_at timestamptz,
      constraint fk_admission_enquiries_institution foreign key (institution_id, society_id)
        references institutions (id, society_id) on delete restrict,
      constraint fk_admission_enquiries_year foreign key (academic_year_id, institution_id)
        references academic_years (id, institution_id) on delete restrict,
      constraint fk_admission_enquiries_class foreign key (admission_for_class_id, institution_id)
        references classes (id, institution_id) on delete restrict,
      constraint fk_admission_enquiries_staff foreign key (assigned_staff_member_id, society_id)
        references staff_members (id, society_id) on delete restrict,
      constraint fk_admission_enquiries_student foreign key (converted_student_id, institution_id)
        references students (id, institution_id) on delete restrict,
      constraint ck_admission_enquiries_status check (status in (0, 1)),
      constraint ck_admission_enquiries_no check (btrim(enquiry_no) <> ''),
      constraint ck_admission_enquiries_first_name check (btrim(student_first_name) <> ''),
      constraint ck_admission_enquiries_gender check (gender is null or gender in (1, 2, 3)),
      constraint ck_admission_enquiries_email check (email = lower(email) and btrim(email) <> ''),
      constraint ck_admission_enquiries_phone check (student_phone ~ '^[0-9]{6,15}$'),
      constraint ck_admission_enquiries_source check (enquiry_source is null or enquiry_source between 1 and 9),
      constraint ck_admission_enquiries_enquiry_status check (enquiry_status between 1 and 7),
      constraint ck_admission_enquiries_converted check (
        (converted_student_id is null) = (converted_at is null)
        and (converted_student_id is null or enquiry_status = 5)
      )
    )
  `.execute(db);
  await sql`
    create unique index uq_admission_enquiries_no on admission_enquiries (institution_id, enquiry_no)
  `.execute(db);
  await sql`
    create unique index uq_admission_enquiries_student on admission_enquiries (converted_student_id)
      where converted_student_id is not null
  `.execute(db);
  await sql`
    create index ix_admission_enquiries_list
      on admission_enquiries (institution_id, academic_year_id, enquiry_status) where status = 1
  `.execute(db);
  await sql`
    create index ix_admission_enquiries_open_follow_up
      on admission_enquiries (institution_id, follow_up_date)
      where status = 1 and enquiry_status in (1, 2, 3, 4)
  `.execute(db);
  await sql`
    create index ix_admission_enquiries_assigned
      on admission_enquiries (assigned_staff_member_id, follow_up_date) where status = 1
  `.execute(db);
  await sql`
    create trigger trg_admission_enquiries_updated before update on admission_enquiries
      for each row execute function set_updated_at()
  `.execute(db);
  await sql`
    create trigger trg_admission_enquiries_version before update on admission_enquiries
      for each row execute function bump_version()
  `.execute(db);

  await sql`alter table admission_enquiries enable row level security`.execute(db);
  await sql`alter table admission_enquiries force row level security`.execute(db);
  await sql`
    create policy admission_enquiries_select on admission_enquiries for select using (
      ${IN_MY_INSTITUTIONS}
      and (app_current_role_code() in (2, 3) or (app_current_role_code() = 4 and ${ASSIGNED_TO_ME}))
    )
  `.execute(db);
  await sql`
    create policy admission_enquiries_insert on admission_enquiries for insert with check (
      ${IN_MY_INSTITUTIONS} and app_current_role_code() in (2, 3)
    )
  `.execute(db);
  await sql`
    create policy admission_enquiries_update on admission_enquiries for update
      using (
        ${IN_MY_INSTITUTIONS}
        and (app_current_role_code() in (2, 3) or (app_current_role_code() = 4 and ${ASSIGNED_TO_ME}))
      )
      with check (
        ${IN_MY_INSTITUTIONS}
        and (app_current_role_code() in (2, 3) or (app_current_role_code() = 4 and ${ASSIGNED_TO_ME}))
      )
  `.execute(db);
  await sql`
    do $$
    begin
      execute format(
        'create policy admission_enquiries_sweeper_select on public.admission_enquiries for select to %I using (true)',
        current_user
      );
    end;
    $$
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke all on admission_enquiries from erp_app;
        grant select, insert, update on admission_enquiries to erp_app;
      end if;
    end;
    $$
  `.execute(db);

  await sql`
    create function maintenance.admission_follow_up_institutions(p_day date)
    returns table (society_id uuid, institution_id uuid)
    language sql
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select distinct e.society_id, e.institution_id
        from public.admission_enquiries e
        join public.institutions n on n.id = e.institution_id and n.status = 1
       where e.status = 1
         and e.enquiry_status in (1, 2, 3, 4)
         and e.follow_up_date = p_day
         and e.assigned_staff_member_id is not null
    $$
  `.execute(db);
  await sql`revoke all on function maintenance.admission_follow_up_institutions(date) from public`.execute(
    db,
  );
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant execute on function maintenance.admission_follow_up_institutions(date) to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the admission enquiries in production');
  }
  await sql`drop function if exists maintenance.admission_follow_up_institutions(date)`.execute(db);
  await sql`drop table if exists admission_enquiries`.execute(db);
}
