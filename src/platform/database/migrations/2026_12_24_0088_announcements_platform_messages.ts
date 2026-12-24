import { sql, type Kysely } from 'kysely';

/**
 * Messages from the platform to every school (DDD 9.8 `platform_messages`; API design PLT-55, PLT-56). One row for
 * each message a Super Admin sends, written once: the number of people told is known when it is sent, and the inbox
 * rows are the notices of the Notifications module. It belongs to no Society, so only Super Admin reads or writes it.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table platform_messages (
      id uuid primary key,
      created_at timestamptz not null default now(),
      created_by uuid not null references users (id),
      audience_type smallint not null,
      title varchar(100) not null,
      body varchar(1000) not null,
      recipient_count integer not null,
      constraint ck_platform_messages_audience check (audience_type between 1 and 3),
      constraint ck_platform_messages_title check (btrim(title) <> ''),
      constraint ck_platform_messages_body check (btrim(body) <> ''),
      constraint ck_platform_messages_recipients check (recipient_count >= 0)
    )
  `.execute(db);
  await sql`create index ix_platform_messages_created on platform_messages (created_at desc, id desc)`.execute(
    db,
  );
  await sql`alter table platform_messages enable row level security`.execute(db);
  await sql`alter table platform_messages force row level security`.execute(db);
  await sql`
    create policy platform_messages_select on platform_messages for select using (app_is_super_admin())
  `.execute(db);
  await sql`
    create policy platform_messages_insert on platform_messages for insert with check (app_is_super_admin())
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke all on table platform_messages from erp_app;
        grant select, insert on table platform_messages to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop platform_messages in production: it holds what was sent');
  }
  await sql`drop table if exists platform_messages`.execute(db);
}
