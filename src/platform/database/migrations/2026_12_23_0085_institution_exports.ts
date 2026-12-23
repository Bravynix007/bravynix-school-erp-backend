import { sql, type Kysely } from 'kysely';

/**
 * Exports (DDD 9.12, API design 16.1, PLT-38, PLT-50 to PLT-52): Super Admin's full export of one Institution, for a
 * school that leaves or a legal request (PRD decision 36, SDD 10.8).
 *
 * - `export_runs`: one export and how it went. V1 makes only type 4, the full Institution export (API design C-09).
 *   `run_status` is 1 Queued, 2 Running, 3 Completed, 4 Failed, as for imports; a failed run carries `error_code`, a
 *   completed one its file (purpose 13) and `tables`, `[{ "name": "students", "rows": 412 }]` in file order.
 *   `includes_sensitive` is a legal export (SDD 13.4), which needs `reason`. Beyond the DDD columns: `reason`,
 *   `tables`, `error_code`, `started_at`.
 * - One run at a time for an Institution (`uq_export_runs_running`, API design 16.3). A run and its file are removed
 *   7 days after it finished: `maintenance.remove_export_runs`, called by the worker's sweep; the file carries its own
 *   `delete_after` and goes with the file sweep.
 * - Row-level security: Super Admin only, as `platform_dues`. An Owner or Admin never sees a run, and the worker works
 *   under a Super Admin tenant. The app role may change the progress columns only and never deletes a run.
 * - `files.content_type` also takes `application/zip`, for purpose 13 alone: the export is one ZIP of CSV files.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table export_runs (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      society_id uuid not null,
      institution_id uuid not null,
      export_type smallint not null,
      parameters jsonb not null default '{}',
      includes_sensitive boolean not null default false,
      reason varchar(500),
      file_id uuid references files (id) on delete restrict,
      run_status smallint not null default 1,
      tables jsonb not null default '[]',
      error_code varchar(40),
      started_at timestamptz,
      finished_at timestamptz,
      constraint fk_export_runs_institution foreign key (institution_id, society_id)
        references institutions (id, society_id) on delete restrict,
      constraint ck_export_runs_type check (export_type = 4),
      constraint ck_export_runs_status check (run_status in (1, 2, 3, 4)),
      constraint ck_export_runs_parameters check (jsonb_typeof(parameters) = 'object'),
      constraint ck_export_runs_tables check (jsonb_typeof(tables) = 'array'),
      constraint ck_export_runs_reason check ((includes_sensitive) = (reason is not null)),
      constraint ck_export_runs_file check ((run_status = 3) = (file_id is not null)),
      constraint ck_export_runs_failure check ((run_status = 4) = (error_code is not null)),
      constraint ck_export_runs_finished check ((run_status in (3, 4)) = (finished_at is not null))
    )
  `.execute(db);
  await sql`
    create unique index uq_export_runs_running on export_runs (institution_id) where run_status in (1, 2)
  `.execute(db);
  await sql`
    create index ix_export_runs_institution on export_runs (institution_id, created_at desc)
  `.execute(db);

  const runs = sql.table('export_runs');
  await sql`alter table ${runs} enable row level security`.execute(db);
  await sql`alter table ${runs} force row level security`.execute(db);
  await sql`create policy export_runs_select on ${runs} for select using (app_is_super_admin())`.execute(
    db,
  );
  await sql`
    create policy export_runs_insert on ${runs} for insert with check (app_is_super_admin())
  `.execute(db);
  await sql`
    create policy export_runs_update on ${runs} for update
      using (app_is_super_admin()) with check (app_is_super_admin())
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke update, delete, truncate on table export_runs from erp_app;
        grant update (run_status, file_id, tables, error_code, started_at, finished_at)
          on table export_runs to erp_app;
      end if;
    end;
    $$
  `.execute(db);

  // The sweep deletes finished runs as the table owner, whom forced row-level security binds (as migration 0041).
  for (const command of ['select', 'delete'] as const) {
    await sql`
      do $$
      begin
        execute format(
          ${sql.lit(`create policy export_runs_sweeper_${command} on public.export_runs for ${command} to %I using (true)`)},
          current_user
        );
      end;
      $$
    `.execute(db);
  }
  await sql`
    create function maintenance.remove_export_runs(p_days integer) returns integer
    language sql
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      with removed as (
        delete from public.export_runs
         where run_status in (3, 4) and finished_at <= now() - make_interval(days => greatest(p_days, 1))
        returning 1
      )
      select count(*)::integer from removed
    $$
  `.execute(db);
  await sql`revoke all on function maintenance.remove_export_runs(integer) from public`.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant execute on function maintenance.remove_export_runs(integer) to erp_app;
      end if;
    end;
    $$
  `.execute(db);

  await sql`alter table files drop constraint ck_files_content_type`.execute(db);
  await sql`
    alter table files add constraint ck_files_content_type check (
      content_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'text/csv')
      or (purpose = 13 and content_type = 'application/zip')
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): a run is the record of who exported what.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop export runs in production');
  }
  await sql`alter table files drop constraint ck_files_content_type`.execute(db);
  await sql`
    alter table files add constraint ck_files_content_type check (
      content_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'text/csv')
    )
  `.execute(db);
  await sql`drop function if exists maintenance.remove_export_runs(integer)`.execute(db);
  await sql`drop table if exists export_runs`.execute(db);
}
