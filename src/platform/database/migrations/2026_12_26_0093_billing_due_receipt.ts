import { sql, type Kysely } from 'kysely';

/**
 * The receipt of a paid platform due, and putting a wrong payment right (PRD 9.3, DDD 9.10, API design BIL-04 and
 * PLT-68 to PLT-72).
 *
 * - `platform_dues.paid_marked_at` is when the due was marked paid: the receipt's "Issued on", the same on every
 *   download. A due paid before this migration has none; its `updated_at` is that time, as nothing could change it
 *   since, and the first change to its payment keeps it here.
 * - `platform_dues.receipt_withdrawn_at`: Super Admin took the receipt back, so the Society is not given it.
 * - A Paid due is no longer wholly final: the payment's details and the receipt may change, and the payment may be
 *   undone (Paid to Due), when the amounts can be edited again. Nothing else about a Paid due changes, and a Cancelled
 *   due stays final.
 * - `files` takes purpose 16, a receipt the server drew. It is made again for each download and removed a day later.
 */
const NEW_COLUMNS = ['paid_marked_at', 'receipt_withdrawn_at'] as const;

/** What may change while a due stays Paid: the payment's details, the receipt and the stamps. */
const PAID_CHANGEABLE = [
  'paid_date',
  'payment_mode',
  'payment_reference',
  ...NEW_COLUMNS,
  'updated_at',
  'updated_by',
  'version',
];

/** What undoing a payment changes: the due is Due again with no payment, and the stamps. */
const UNDO_CHANGEABLE = ['due_status', ...PAID_CHANGEABLE];

const without = (record: 'old' | 'new', columns: readonly string[]) =>
  `(to_jsonb(${record}) - array[${columns.map((column) => `'${column}'`).join(', ')}])`;

const REFUSE_FINAL_CHANGE = (body: string) => sql`
  create or replace function platform_dues_refuse_final_change() returns trigger
  language plpgsql as $$
  begin
    ${sql.raw(body)}
    return new;
  end;
  $$
`;

const REFUSE = `raise exception 'A % due cannot be changed this way',
        case old.due_status when 2 then 'Paid' else 'Cancelled' end
        using errcode = 'check_violation', constraint = 'ck_platform_dues_final';`;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table platform_dues
      add column paid_marked_at timestamptz,
      add column receipt_withdrawn_at timestamptz,
      add constraint ck_platform_dues_receipt check (
        due_status = 2 or (paid_marked_at is null and receipt_withdrawn_at is null)
      )
  `.execute(db);
  await sql
    .raw(
      `
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant update (${NEW_COLUMNS.join(', ')}) on table platform_dues to erp_app;
      end if;
    end;
    $$
  `,
    )
    .execute(db);
  await REFUSE_FINAL_CHANGE(`
    if old.due_status = 2 then
      if not (
        (new.due_status = 2 and ${without('new', PAID_CHANGEABLE)} = ${without('old', PAID_CHANGEABLE)})
        or (new.due_status = 1 and ${without('new', UNDO_CHANGEABLE)} = ${without('old', UNDO_CHANGEABLE)})
      ) then
        ${REFUSE}
      end if;
    elsif old.due_status <> 1 then
      ${REFUSE}
    end if;
  `).execute(db);

  await sql`alter table files drop constraint ck_files_purpose`.execute(db);
  await sql`
    alter table files add constraint ck_files_purpose check (purpose between 1 and 16)
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the receipts of platform dues in production');
  }
  await sql`alter table files drop constraint ck_files_purpose`.execute(db);
  // `not valid`: the receipts already drawn stay until the sweep takes them.
  await sql`
    alter table files add constraint ck_files_purpose check (purpose between 1 and 15) not valid
  `.execute(db);
  await REFUSE_FINAL_CHANGE(`
    if old.due_status <> 1 then
      ${REFUSE}
    end if;
  `).execute(db);
  await sql`
    alter table platform_dues
      drop constraint if exists ck_platform_dues_receipt,
      drop column if exists paid_marked_at,
      drop column if exists receipt_withdrawn_at
  `.execute(db);
}
