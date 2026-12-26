import { sql, type Kysely } from 'kysely';

/**
 * The proof that a platform due was paid (PRD 9.3, DDD 9.10, API design PLT-65 to PLT-67): a screenshot or a PDF that
 * BravyNix keeps for itself.
 *
 * - `files` takes purpose 15. It belongs to the Institution of the due, so a Society's deletion removes it with the
 *   rest, but the Society never sees it: the Owner's and Admin's policies leave purpose 15 out, and Super Admin reads
 *   and confirms it through policies of its own, with no Society in the request.
 * - `platform_due_proofs`: which file proves which due, at most one, and only for a Paid due. It is its own table
 *   because a Paid due is final and its row is never changed. A proof is replaced or taken off by deleting the row.
 *   Row-level security: Super Admin only.
 * - A proof file that no row points at (never attached, or taken off) is given up by the file sweep.
 */
const EXPIRE_FILES = (withDueProofs: boolean) => sql`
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
             or (f.purpose = 1 and not exists (
               select 1 from public.societies s where s.logo_file_id = f.id))
             or (f.purpose = 2 and not exists (
               select 1 from public.institutions i where i.logo_file_id = f.id))
             ${sql.raw(
               withDueProofs
                 ? `or (f.purpose = 15 and not exists (
               select 1 from public.platform_due_proofs p where p.file_id = f.id))`
                 : '',
             )}
           ))
         )
      returning 1
    )
    select count(*)::integer from given
  $$
`;

const IN_SCOPE = sql`
  society_id = app_current_society_id()
  and (institution_id is null or institution_id = any (app_current_institution_ids()))
`;

// The role is read directly, not through `app_is_super_admin()`: a definer sweep reads these tables with no `public`
// on its search path, where that function's body could not find `app_current_role_code()`.
const SUPER_ADMIN = sql`app_current_role_code() = 1`;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table files drop constraint ck_files_purpose`.execute(db);
  await sql`
    alter table files add constraint ck_files_purpose check (purpose between 1 and 15)
  `.execute(db);

  await sql`alter policy files_select on files using (${IN_SCOPE} and purpose <> 15)`.execute(db);
  await sql`
    alter policy files_insert on files with check (${IN_SCOPE} and (purpose <> 15 or ${SUPER_ADMIN}))
  `.execute(db);
  await sql`
    alter policy files_update on files
      using (${IN_SCOPE} and purpose <> 15) with check (${IN_SCOPE} and purpose <> 15)
  `.execute(db);
  await sql`
    create policy files_select_platform_proof on files for select
      using (${SUPER_ADMIN} and purpose = 15)
  `.execute(db);
  await sql`
    create policy files_update_platform_proof on files for update
      using (${SUPER_ADMIN} and purpose = 15) with check (${SUPER_ADMIN} and purpose = 15)
  `.execute(db);

  await sql`
    alter table platform_dues
      add constraint uq_platform_dues_id_tenant unique (id, institution_id, society_id)
  `.execute(db);
  await sql`
    create table platform_due_proofs (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid not null references users (id),
      society_id uuid not null,
      institution_id uuid not null,
      due_id uuid not null,
      file_id uuid not null,
      constraint fk_platform_due_proofs_due foreign key (due_id, institution_id, society_id)
        references platform_dues (id, institution_id, society_id) on delete restrict,
      constraint fk_platform_due_proofs_file foreign key (file_id, society_id)
        references files (id, society_id) on delete restrict,
      constraint uq_platform_due_proofs_due unique (due_id),
      constraint uq_platform_due_proofs_file unique (file_id)
    )
  `.execute(db);

  const proofs = sql.table('platform_due_proofs');
  await sql`alter table ${proofs} enable row level security`.execute(db);
  await sql`alter table ${proofs} force row level security`.execute(db);
  await sql`
    create policy platform_due_proofs_select on ${proofs} for select using (${SUPER_ADMIN})
  `.execute(db);
  await sql`
    create policy platform_due_proofs_insert on ${proofs} for insert with check (
      ${SUPER_ADMIN}
      and exists (select 1 from platform_dues d where d.id = due_id and d.due_status = 2)
    )
  `.execute(db);
  await sql`
    create policy platform_due_proofs_delete on ${proofs} for delete using (${SUPER_ADMIN})
  `.execute(db);
  // The sweep (which proof files are still used) and the purge of a Society read and delete as the table owner, whom
  // the forced policies bind.
  await sql`
    do $$
    begin
      execute format(
        'create policy platform_due_proofs_sweeper_select on public.platform_due_proofs for select to %I using (true)',
        current_user
      );
      execute format(
        'create policy platform_due_proofs_purger on public.platform_due_proofs for all to %I
           using (society_id = (select maintenance.purge_society_id())) with check (false)',
        current_user
      );
    end;
    $$
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke update, truncate on table platform_due_proofs from erp_app;
      end if;
    end;
    $$
  `.execute(db);

  await EXPIRE_FILES(true).execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): proofs of payment are BravyNix's own records.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the proofs of platform payments in production');
  }
  await EXPIRE_FILES(false).execute(db);
  await sql`drop table if exists platform_due_proofs`.execute(db);
  await sql`
    alter table platform_dues drop constraint if exists uq_platform_dues_id_tenant
  `.execute(db);
  await sql`drop policy if exists files_update_platform_proof on files`.execute(db);
  await sql`drop policy if exists files_select_platform_proof on files`.execute(db);
  await sql`alter policy files_select on files using (${IN_SCOPE})`.execute(db);
  await sql`alter policy files_insert on files with check (${IN_SCOPE})`.execute(db);
  await sql`
    alter policy files_update on files using (${IN_SCOPE}) with check (${IN_SCOPE})
  `.execute(db);
  await sql`alter table files drop constraint ck_files_purpose`.execute(db);
  // `not valid`: the rows of proofs already uploaded stay, and no new one can be made.
  await sql`
    alter table files add constraint ck_files_purpose check (purpose between 1 and 14) not valid
  `.execute(db);
}
