import { sql, type Kysely } from 'kysely';

/**
 * Announcements (DDD 9.8 `announcements`; API design ANN-01; PRD 7.17): one-way messages from admins and teachers.
 * A row is written once and never changed: the number of people told is known when it is sent, and the inbox rows
 * are the notices of the Notifications module. The app role may read and insert and nothing else.
 *
 * The row-level policy is the one of the Institution tables, and a Society-wide announcement (an Owner telling every
 * Institution) has no Institution and is the Owner's alone.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table announcements (
      id uuid primary key,
      created_at timestamptz not null default now(),
      created_by uuid not null references users (id),
      society_id uuid not null references societies (id),
      institution_id uuid references institutions (id),
      sender_role_code smallint not null,
      sender_display_name varchar(200) not null,
      audience_type smallint not null,
      target_section_id uuid references sections (id),
      target_student_id uuid references students (id),
      target_staff_member_id uuid references staff_members (id),
      title varchar(100) not null,
      body varchar(1000) not null,
      recipient_count integer not null default 0,
      constraint ck_announcements_sender_role check (sender_role_code in (2, 3, 4)),
      constraint ck_announcements_audience check (audience_type between 1 and 6),
      constraint ck_announcements_title check (btrim(title) <> ''),
      constraint ck_announcements_body check (btrim(body) <> ''),
      constraint ck_announcements_recipients check (recipient_count >= 0),
      constraint ck_announcements_target check (
        (audience_type = 4) = (target_section_id is not null)
        and (audience_type = 5) = (target_student_id is not null)
        and (audience_type = 6) = (target_staff_member_id is not null)
      )
    )
  `.execute(db);
  await sql`create index ix_announcements_society_created on announcements (society_id, created_at)`.execute(
    db,
  );
  await sql`alter table announcements enable row level security`.execute(db);
  await sql`alter table announcements force row level security`.execute(db);
  const scope = `society_id = app_current_society_id()
        and (institution_id = any (app_current_institution_ids())
          or (institution_id is null and app_current_role_code() = 2))`;
  await sql
    .raw(`create policy announcements_select on announcements for select using (${scope})`)
    .execute(db);
  await sql
    .raw(`create policy announcements_insert on announcements for insert with check (${scope})`)
    .execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke all on table announcements from erp_app;
        grant select, insert on table announcements to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): announcements are records people were told.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop announcements in production: they are what people were told');
  }
  await sql`drop table if exists announcements`.execute(db);
}
