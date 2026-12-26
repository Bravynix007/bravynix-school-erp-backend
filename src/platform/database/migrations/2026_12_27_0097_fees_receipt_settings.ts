import { sql, type Kysely } from 'kysely';

/**
 * What a school adds to the head of its fee receipts (PRD 8.4, DDD 9.9, API design FEE-22 to FEE-24).
 *
 * - `fee_receipt_settings`: one row for an Institution that has saved its choice: whether a receipt prints the logo,
 *   the address and the phone number, and the address and the number to print instead of the profile's. An
 *   Institution with no row prints none of the three. Its Owner and Admins read and change it.
 * - `fee_receipts.logo_file_id`: the logo a receipt was made with. The address and the number are in the snapshot.
 *   It is never changed, and the file sweep keeps a logo that a receipt still prints after the school replaces it.
 */
const EXPIRE_FILES = (withReceiptLogos: boolean) => sql`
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
               select 1 from public.institutions i where i.logo_file_id = f.id)
               ${sql.raw(
                 withReceiptLogos
                   ? `and not exists (
               select 1 from public.fee_receipts r where r.logo_file_id = f.id)`
                   : '',
               )})
             or (f.purpose = 15 and not exists (
               select 1 from public.platform_due_proofs p where p.file_id = f.id))
           ))
         )
      returning 1
    )
    select count(*)::integer from given
  $$
`;

/** The guard of migration 0063: a receipt is cancelled and nothing else of it is edited. */
const GUARD = (withLogo: boolean) =>
  sql.raw(`
  create or replace function fee_receipts_guard() returns trigger language plpgsql as $$
  begin
    if new.id is distinct from old.id
      or new.fee_account_id is distinct from old.fee_account_id
      or new.institution_id is distinct from old.institution_id
      or new.academic_year_id is distinct from old.academic_year_id
      or new.receipt_no is distinct from old.receipt_no
      or new.receipt_seq is distinct from old.receipt_seq
      or new.amount is distinct from old.amount
      or new.paid_date is distinct from old.paid_date
      or new.payment_mode is distinct from old.payment_mode
      or new.reference_no is distinct from old.reference_no
      or new.note is distinct from old.note
      or new.receipt_snapshot is distinct from old.receipt_snapshot
      ${withLogo ? 'or new.logo_file_id is distinct from old.logo_file_id' : ''}
      or new.created_at is distinct from old.created_at
      or new.created_by is distinct from old.created_by
    then
      raise exception 'A fee receipt is never edited' using errcode = '23514';
    end if;
    if old.receipt_status = 0 and new.receipt_status is distinct from 0 then
      raise exception 'A cancelled fee receipt stays cancelled' using errcode = '23514';
    end if;
    if old.receipt_status = 0 and (
      new.cancelled_at is distinct from old.cancelled_at
      or new.cancelled_by is distinct from old.cancelled_by
      or new.cancel_reason is distinct from old.cancel_reason
    ) then
      raise exception 'A cancelled fee receipt stays cancelled' using errcode = '23514';
    end if;
    return new;
  end;
  $$
`);

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table fee_receipt_settings (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      version integer not null default 1,
      society_id uuid not null,
      institution_id uuid not null,
      show_logo boolean not null,
      show_address boolean not null,
      show_phone boolean not null,
      address varchar(300),
      phone varchar(20),
      constraint fk_fee_receipt_settings_institution foreign key (institution_id, society_id)
        references institutions (id, society_id) on delete restrict,
      constraint uq_fee_receipt_settings_institution unique (institution_id),
      constraint ck_fee_receipt_settings_address check (address is null or btrim(address) <> ''),
      constraint ck_fee_receipt_settings_phone check (phone is null or btrim(phone) <> '')
    )
  `.execute(db);
  await sql`
    create trigger trg_fee_receipt_settings_updated before update on fee_receipt_settings
      for each row execute function set_updated_at()
  `.execute(db);
  await sql`
    create trigger trg_fee_receipt_settings_version before update on fee_receipt_settings
      for each row execute function bump_version()
  `.execute(db);
  const inScope = sql`
    society_id = app_current_society_id() and institution_id = any (app_current_institution_ids())
  `;
  await sql`alter table fee_receipt_settings enable row level security`.execute(db);
  await sql`alter table fee_receipt_settings force row level security`.execute(db);
  await sql`
    create policy fee_receipt_settings_select on fee_receipt_settings for select using (${inScope})
  `.execute(db);
  await sql`
    create policy fee_receipt_settings_insert on fee_receipt_settings for insert with check (${inScope})
  `.execute(db);
  await sql`
    create policy fee_receipt_settings_update on fee_receipt_settings for update
      using (${inScope}) with check (${inScope})
  `.execute(db);

  await sql`
    alter table fee_receipts
      add column logo_file_id uuid,
      add constraint fk_fee_receipts_logo foreign key (logo_file_id, society_id)
        references files (id, society_id) on delete restrict
  `.execute(db);
  // A child of a key into `files`, which a purge deletes from (migration 0091).
  await sql`
    create index ix_fee_receipts_logo_file_id_key on fee_receipts (logo_file_id)
  `.execute(db);
  await GUARD(true).execute(db);

  // The purge of a Society and the file sweep (which logos are still printed) read as the table owner, whom the
  // forced policies bind.
  await sql`
    do $$
    begin
      execute format(
        'create policy fee_receipt_settings_purger on public.fee_receipt_settings for all to %I
           using (society_id = (select maintenance.purge_society_id())) with check (false)',
        current_user
      );
      execute format(
        'create policy fee_receipts_sweeper_select on public.fee_receipts for select to %I using (true)',
        current_user
      );
    end;
    $$
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke delete, truncate on table fee_receipt_settings from erp_app;
      end if;
    end;
    $$
  `.execute(db);
  await EXPIRE_FILES(true).execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): the schools' receipts print from here.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the settings and logos of fee receipts in production');
  }
  await EXPIRE_FILES(false).execute(db);
  await sql`drop policy if exists fee_receipts_sweeper_select on fee_receipts`.execute(db);
  await GUARD(false).execute(db);
  await sql`
    alter table fee_receipts
      drop constraint if exists fk_fee_receipts_logo,
      drop column if exists logo_file_id
  `.execute(db);
  await sql`drop table if exists fee_receipt_settings`.execute(db);
}
