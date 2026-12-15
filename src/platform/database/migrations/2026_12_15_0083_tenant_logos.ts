import { sql, type Kysely } from 'kysely';

/**
 * Logos (DDD 9.3 `logo_file_id`, 16.2 purposes 1 and 2; API design 15.2): a Society and an Institution each point at a
 * Ready public file of their own Society, set by PLT-48 (Super Admin, the Society's logo) and INS-11 (the Owner or an
 * Admin of the Institution, its logo).
 *
 * - `logo_file_id` on both tables, with a key on `(file, Society)`, so a logo can only be a file of the same Society.
 * - `app_logo_keys(owner ids, now)` answers the object key of the logo of each Society or Institution named, when that
 *   logo is Ready and not due to be removed. A logo is meant to be seen by anyone (DDD 16.2: "Anyone" may get a link),
 *   and a parent's request has no Society, so its row-level security cannot read `institutions`; the function reads as
 *   the table owner, whom the forced policies bind, so the owner gets a read policy on `societies`, as the sweeps
 *   do (`institutions` has one since migration 0067). It gives out nothing but the keys of public logos.
 * - Super Admin uploads a Society's logo from the console, with no Society in the request: `files_select_platform_logo`
 *   and `files_update_platform_logo` let them read and confirm the file of a Society logo (purpose 1), and nothing else.
 * - A logo that nothing points at any more (replaced, or taken off) is given up by the sweep like a photo
 *   (`maintenance.expire_files`, purposes 1 and 2).
 */
const EXPIRE_FILES = (withLogos: boolean) => sql`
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
             or (f.purpose = 11 and not exists (
               select 1 from public.ad_banners b where b.image_file_id = f.id))
             ${sql.raw(
               withLogos
                 ? `or (f.purpose = 1 and not exists (
               select 1 from public.societies s where s.logo_file_id = f.id))
             or (f.purpose = 2 and not exists (
               select 1 from public.institutions i where i.logo_file_id = f.id))`
                 : '',
             )}
           ))
         )
      returning 1
    )
    select count(*)::integer from given
  $$
`;

// The role is read directly, not through `app_is_super_admin()`: a definer sweep reading `files` runs with no `public` on
// its search path, where that function's body could not find `app_current_role_code()`.
const PLATFORM_LOGO = sql`app_current_role_code() = 1 and purpose = 1`;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table societies
      add column logo_file_id uuid,
      add constraint fk_societies_logo_file foreign key (logo_file_id, id)
        references files (id, society_id) on delete restrict
  `.execute(db);
  await sql`
    alter table institutions
      add column logo_file_id uuid,
      add constraint fk_institutions_logo_file foreign key (logo_file_id, society_id)
        references files (id, society_id) on delete restrict
  `.execute(db);
  await sql`
    create policy files_select_platform_logo on files for select using (${PLATFORM_LOGO})
  `.execute(db);
  await sql`
    create policy files_update_platform_logo on files for update
      using (${PLATFORM_LOGO}) with check (${PLATFORM_LOGO})
  `.execute(db);

  // `institutions` has had its owner read policy since the fee reminder sweep (migration 0067).
  await sql`
    do $$
    begin
      execute format('create policy societies_sweeper_select on public.societies for select to %I using (true)', current_user);
    end;
    $$
  `.execute(db);
  await sql`
    create function app_logo_keys(p_owner_ids uuid[], p_now timestamptz)
    returns table (owner_id uuid, object_key varchar)
    language sql
    stable
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select s.id, f.object_key
        from public.societies s
        join public.files f on f.id = s.logo_file_id
       where s.id = any (p_owner_ids)
         and f.file_status = 2 and (f.delete_after is null or f.delete_after > p_now)
      union all
      select i.id, f.object_key
        from public.institutions i
        join public.files f on f.id = i.logo_file_id
       where i.id = any (p_owner_ids)
         and f.file_status = 2 and (f.delete_after is null or f.delete_after > p_now)
    $$
  `.execute(db);
  await sql`revoke all on function app_logo_keys(uuid[], timestamptz) from public`.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant execute on function app_logo_keys(uuid[], timestamptz) to erp_app;
      end if;
    end;
    $$
  `.execute(db);
  await EXPIRE_FILES(true).execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): Societies and Institutions point at their logos.
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing to drop the logos in production: Societies and Institutions refer to them',
    );
  }
  await EXPIRE_FILES(false).execute(db);
  await sql`drop function if exists app_logo_keys(uuid[], timestamptz)`.execute(db);
  await sql`drop policy if exists societies_sweeper_select on societies`.execute(db);
  await sql`drop policy if exists files_update_platform_logo on files`.execute(db);
  await sql`drop policy if exists files_select_platform_logo on files`.execute(db);
  await sql`alter table institutions drop column if exists logo_file_id`.execute(db);
  await sql`alter table societies drop column if exists logo_file_id`.execute(db);
}
