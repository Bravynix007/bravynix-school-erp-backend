import { sql, type Kysely } from 'kysely';

/**
 * The contact details BravyNix prints on a receipt, edited in the console (PRD 9.3, DDD 9.10, API design PLT-74 and
 * PLT-75), so that changing them needs no deploy.
 *
 * - `receipt_contacts` is one row, made here empty: until Super Admin saves, a receipt prints what the server is
 *   configured with. Only Super Admin reads or changes it.
 * - A due keeps the details its receipt was issued with (`platform_dues.receipt_email`, `receipt_phone`,
 *   `receipt_address`), taken when it is marked paid and again when its receipt is issued again, so a later change
 *   leaves an issued receipt as it was. A due paid before this migration has none.
 * - An email is always there when details are; the phone and the address may be left out.
 */
const NEW_COLUMNS = ['receipt_email', 'receipt_phone', 'receipt_address'] as const;

/** What may change while a due stays Paid: what migration 0093 allowed, and the details kept for its receipt. */
const PAID_CHANGEABLE = [
  'paid_date',
  'payment_mode',
  'payment_reference',
  'paid_marked_at',
  'receipt_withdrawn_at',
  ...NEW_COLUMNS,
  'updated_at',
  'updated_by',
  'version',
];

const without = (record: 'old' | 'new', columns: readonly string[]) =>
  `(to_jsonb(${record}) - array[${columns.map((column) => `'${column}'`).join(', ')}])`;

const REFUSE = `raise exception 'A % due cannot be changed this way',
        case old.due_status when 2 then 'Paid' else 'Cancelled' end
        using errcode = 'check_violation', constraint = 'ck_platform_dues_final';`;

/** The trigger function of migration 0093 with the columns a Paid due may change. */
const refuseFinalChange = (paid: readonly string[]) =>
  sql.raw(`
  create or replace function platform_dues_refuse_final_change() returns trigger
  language plpgsql as $$
  begin
    if old.due_status = 2 then
      if not (
        (new.due_status = 2 and ${without('new', paid)} = ${without('old', paid)})
        or (new.due_status = 1
          and ${without('new', ['due_status', ...paid])} = ${without('old', ['due_status', ...paid])})
      ) then
        ${REFUSE}
      end if;
    elsif old.due_status <> 1 then
      ${REFUSE}
    end if;
    return new;
  end;
  $$
`);

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table receipt_contacts (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      version integer not null default 1,
      only_row boolean not null default true,
      email varchar(254),
      phone varchar(20),
      address varchar(200),
      constraint uq_receipt_contacts_only_row unique (only_row),
      constraint ck_receipt_contacts_only_row check (only_row),
      constraint ck_receipt_contacts_email check (
        email is not null or (phone is null and address is null)
      )
    )
  `.execute(db);
  await sql`
    create trigger trg_receipt_contacts_updated before update on receipt_contacts
      for each row execute function set_updated_at()
  `.execute(db);
  await sql`
    create trigger trg_receipt_contacts_version before update on receipt_contacts
      for each row execute function bump_version()
  `.execute(db);
  // Before row-level security, which would refuse the owner's insert too.
  await sql`insert into receipt_contacts default values`.execute(db);
  await sql`alter table receipt_contacts enable row level security`.execute(db);
  await sql`alter table receipt_contacts force row level security`.execute(db);
  await sql`
    create policy receipt_contacts_select on receipt_contacts for select using (app_is_super_admin())
  `.execute(db);
  await sql`
    create policy receipt_contacts_update on receipt_contacts for update
      using (app_is_super_admin()) with check (app_is_super_admin())
  `.execute(db);

  await sql`
    alter table platform_dues
      add column receipt_email varchar(254),
      add column receipt_phone varchar(20),
      add column receipt_address varchar(200),
      add constraint ck_platform_dues_receipt_contacts check (
        (due_status = 2 or receipt_email is null)
        and (receipt_email is not null or (receipt_phone is null and receipt_address is null))
      )
  `.execute(db);
  await sql
    .raw(
      `
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke all on table receipt_contacts from erp_app;
        grant select, update on table receipt_contacts to erp_app;
        grant update (${NEW_COLUMNS.join(', ')}) on table platform_dues to erp_app;
      end if;
    end;
    $$
  `,
    )
    .execute(db);
  await refuseFinalChange(PAID_CHANGEABLE).execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the contact details of receipts in production');
  }
  const added: readonly string[] = NEW_COLUMNS;
  await refuseFinalChange(PAID_CHANGEABLE.filter((column) => !added.includes(column))).execute(db);
  await sql`
    alter table platform_dues
      drop constraint if exists ck_platform_dues_receipt_contacts,
      drop column if exists receipt_email,
      drop column if exists receipt_phone,
      drop column if exists receipt_address
  `.execute(db);
  await sql`drop table if exists receipt_contacts`.execute(db);
}
