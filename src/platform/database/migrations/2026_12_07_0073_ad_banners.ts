import { sql, type Kysely } from 'kysely';

/**
 * Ads (DDD 9.8 `ad_banners`; API design ADS-01 to ADS-04, PRD 7.14): the banners of the home carousel. Scope works as
 * for events: scope 1 belongs to the Society and shows in every Institution of it, scope 2 to one Institution.
 *
 * - Row-level security as for events (`events_select`, `events_select_child`): a person reads the banners of their
 *   Society that are Society-wide or in an Institution of their scope; a parent reads the active ones for everyone or
 *   for parents of their child's Institution. Only a Society Owner (role 2) or an Institution Admin (role 3) writes,
 *   and only the Owner writes a Society-wide one, so a service that forgot the rule still could not break it. Soft
 *   delete only: the app role has no DELETE right.
 * - The banner's picture is a Ready public file of purpose 11. `files_select_public` is replaced so a parent, whose
 *   request has no Society, also reads the row of a picture that a banner they can read points at. A picture no
 *   banner points at any more is given up by the sweep like an event's (`maintenance.expire_files`, purpose 11), which
 *   reads `ad_banners` as the table owner and so gets a read policy as the other tables do.
 */
const writable = sql`
  society_id = app_current_society_id()
  and app_current_role_code() in (2, 3)
  and (
    institution_id = any (app_current_institution_ids())
    or (institution_id is null and app_current_role_code() = 2)
  )
`;

const EXPIRE_FILES = (withBanners: boolean) => sql`
  create or replace function maintenance.expire_files(p_document_days integer, p_grace_hours integer)
  returns integer
  language sql
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    with given as (
      update public.files f
         set delete_after = now()
       where f.file_status = 2
         and f.delete_after is null
         and (
           (f.purpose in (5, 6) and exists (
             select 1 from public.documents d
              where d.file_id = f.id and d.status = 0
                and d.updated_at <= now() - make_interval(days => p_document_days)
           ))
           or (f.confirmed_at <= now() - make_interval(hours => p_grace_hours) and (
             (f.purpose = 3 and not exists (
               select 1 from public.students s where s.photo_file_id = f.id))
             or (f.purpose = 4 and not exists (
               select 1 from public.staff_members m where m.photo_file_id = f.id))
             or (f.purpose in (5, 6) and not exists (
               select 1 from public.documents d where d.file_id = f.id))
             or (f.purpose = 10 and not exists (
               select 1 from public.events e where e.image_file_id = f.id))
             ${sql.raw(
               withBanners
                 ? `or (f.purpose = 11 and not exists (
               select 1 from public.ad_banners b where b.image_file_id = f.id))`
                 : '',
             )}
           ))
         )
      returning 1
    )
    select count(*)::integer from given
  $$
`;

const PUBLIC_FILES = (withBanners: boolean) => sql`
  create policy files_select_public on files for select
    using (
      storage_bucket = 2
      and (
        society_id = app_current_society_id()
        or (
          app_current_role_code() = 5
          and (
            exists (select 1 from events e where e.image_file_id = files.id)
            ${sql.raw(
              withBanners
                ? 'or exists (select 1 from ad_banners b where b.image_file_id = files.id)'
                : '',
            )}
          )
        )
      )
    )
`;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table ad_banners (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      version integer not null default 1,
      status smallint not null default 1,
      society_id uuid not null references societies (id) on delete restrict,
      scope smallint not null,
      institution_id uuid,
      title varchar(100) not null,
      image_file_id uuid not null,
      source_image_url varchar(2048),
      link_url varchar(2048),
      start_date date not null,
      end_date date not null,
      audience smallint not null default 1,
      display_order smallint not null default 0,
      constraint uq_ad_banners_id_society unique (id, society_id),
      constraint fk_ad_banners_institution foreign key (institution_id, society_id)
        references institutions (id, society_id) on delete restrict,
      constraint fk_ad_banners_image_file foreign key (image_file_id, society_id)
        references files (id, society_id) on delete restrict,
      constraint ck_ad_banners_status check (status in (0, 1)),
      constraint ck_ad_banners_scope check (scope in (1, 2)),
      constraint ck_ad_banners_scope_institution check ((scope = 2) = (institution_id is not null)),
      constraint ck_ad_banners_title check (btrim(title) <> ''),
      constraint ck_ad_banners_dates check (end_date >= start_date),
      constraint ck_ad_banners_audience check (audience in (1, 2, 3)),
      constraint ck_ad_banners_order check (display_order between 0 and 999),
      constraint ck_ad_banners_link check (link_url is null or link_url like 'https://%'),
      constraint ck_ad_banners_source check (source_image_url is null or source_image_url like 'https://%')
    )
  `.execute(db);
  await sql`
    create index ix_ad_banners_society_dates on ad_banners (society_id, start_date, end_date)
      where status = 1
  `.execute(db);
  await sql`create index ix_ad_banners_image_file on ad_banners (image_file_id)`.execute(db);
  await sql`
    create trigger trg_ad_banners_updated before update on ad_banners
      for each row execute function set_updated_at()
  `.execute(db);
  await sql`
    create trigger trg_ad_banners_version before update on ad_banners
      for each row execute function bump_version()
  `.execute(db);

  await sql`alter table ad_banners enable row level security`.execute(db);
  await sql`alter table ad_banners force row level security`.execute(db);
  await sql`
    create policy ad_banners_select on ad_banners for select using (
      society_id = app_current_society_id()
      and (institution_id is null or institution_id = any (app_current_institution_ids()))
    )
  `.execute(db);
  await sql`
    create policy ad_banners_select_child on ad_banners for select using (
      app_current_role_code() = 5
      and status = 1
      and audience in (1, 2)
      and exists (
        select 1 from students s
        where s.id = any (app_current_child_ids())
          and s.society_id = ad_banners.society_id
          and (ad_banners.institution_id is null or ad_banners.institution_id = s.institution_id)
      )
    )
  `.execute(db);
  await sql`create policy ad_banners_insert on ad_banners for insert with check (${writable})`.execute(
    db,
  );
  await sql`
    create policy ad_banners_update on ad_banners for update using (${writable}) with check (${writable})
  `.execute(db);
  await sql`
    do $$
    begin
      execute format('create policy ad_banners_sweeper_select on public.ad_banners for select to %I using (true)', current_user);
    end;
    $$
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke all on table ad_banners from erp_app;
        grant select, insert, update on table ad_banners to erp_app;
      end if;
    end;
    $$
  `.execute(db);

  await sql`drop policy files_select_public on files`.execute(db);
  await PUBLIC_FILES(true).execute(db);
  await EXPIRE_FILES(true).execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): banners hold the pictures people chose.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop ad_banners in production: it holds advertisements');
  }
  await EXPIRE_FILES(false).execute(db);
  await sql`drop policy if exists files_select_public on files`.execute(db);
  await PUBLIC_FILES(false).execute(db);
  await sql`drop table if exists ad_banners`.execute(db);
}
