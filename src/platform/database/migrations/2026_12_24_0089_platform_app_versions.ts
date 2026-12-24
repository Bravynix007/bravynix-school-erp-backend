import { sql, type Kysely } from 'kysely';

/**
 * The oldest mobile app version that may still call the API, one row for each phone platform (DDD 9.2
 * `app_versions`; API design 5.2, PLT-57, PLT-58). The two rows are made here with no forced update; Super Admin
 * changes them and nobody adds or removes one. Every request of a phone reads them before anyone is signed in, and
 * the values are what a 426 answer tells, so everyone may read them.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table app_versions (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      version integer not null default 1,
      platform smallint not null,
      minimum_version varchar(20),
      update_url varchar(500),
      constraint uq_app_versions_platform unique (platform),
      constraint ck_app_versions_platform check (platform in (1, 2)),
      constraint ck_app_versions_minimum check (minimum_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
      constraint ck_app_versions_url check (update_url like 'https://%'),
      constraint ck_app_versions_forced check (minimum_version is null or update_url is not null)
    )
  `.execute(db);
  await sql`
    create trigger trg_app_versions_updated before update on app_versions
      for each row execute function set_updated_at()
  `.execute(db);
  await sql`
    create trigger trg_app_versions_version before update on app_versions
      for each row execute function bump_version()
  `.execute(db);
  // Before row-level security, which would refuse the owner's inserts too.
  await sql`insert into app_versions (platform) values (1), (2)`.execute(db);
  await sql`alter table app_versions enable row level security`.execute(db);
  await sql`alter table app_versions force row level security`.execute(db);
  await sql`create policy app_versions_select on app_versions for select using (true)`.execute(db);
  await sql`
    create policy app_versions_update on app_versions for update
      using (app_is_super_admin()) with check (app_is_super_admin())
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke all on table app_versions from erp_app;
        grant select, update on table app_versions to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop app_versions in production: phones are gated by it');
  }
  await sql`drop table if exists app_versions`.execute(db);
}
