import { sql, type Kysely } from 'kysely';

/**
 * Fees (DDD 9.9, PRD 8): the seven tables, in one migration so the rules that read one from another can be tested
 * together.
 *
 * - `fee_structures` holds the fees of one class (`section_id` empty) or one section for one academic year, with the
 *   net `total_amount` and the `instalment_count`. One active structure per class, and one per section, per year
 *   (`uq_fee_structures_class`, `uq_fee_structures_section`), so two admins adding one at once get one 201 and one 409.
 *   `fee_structure_categories` lists what is billed (an amount above zero, a discount from zero to the amount, unique
 *   by name among the active ones) and `fee_structure_instalments` the plan: how many instalments and when each falls
 *   due, replaced as a set when the plan is edited (the app role may delete them).
 * - `student_fee_accounts` is one student's fees for one year, the row a payment locks. Its `total_payable_amount` is
 *   written with the base, the discounts and the extra concession (`ck_student_fee_accounts_total`); the balance
 *   and the payment status are generated, so they cannot drift. `paid_amount <= total_payable_amount`: an edit that
 *   would leave a parent overpaid is refused until a receipt is cancelled. The enrolment and the structure are of the
 *   account's own year and Institution, and an enrolment has one account (`uq_student_fee_accounts_enrolment`).
 *   `student_fee_account_lines` (one per category, with a generated net) and `student_fee_instalments` (equal split, a
 *   rounding difference in the last, status derived on read) are recomputed in place, so the app role may delete them.
 * - `fee_receipts` is one payment and its numbered receipt (DDD M6). It is never edited and never deleted: a trigger
 *   refuses to change any column but the PDF link, the proof link and the cancel columns, and refuses to bring a
 *   cancelled receipt back. `receipt_no` is `varchar(80)` (an Institution code can be 50 characters) and is unique in
 *   the Institution. Created now so that the rules which read it can be tested; its endpoints come with Phase 7 B5.
 * - Institution-level row-level security (DDD 15.3). A parent reads the account, lines, instalments and receipts of
 *   their own child's enrolments, and the structure (with its categories) their child is billed through, and no other
 *   child's or structure; the plan is read through the instalments on the account. Nothing is deleted from the structure, account
 *   or receipt tables (the app role has no DELETE right).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table fee_structures (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      version integer not null default 1,
      status smallint not null default 1,
      society_id uuid not null references societies (id) on delete restrict,
      institution_id uuid not null,
      academic_year_id uuid not null,
      class_id uuid not null,
      section_id uuid,
      total_amount numeric(12, 2) not null,
      instalment_count smallint not null default 1,
      constraint fk_fee_structures_institution foreign key (institution_id, society_id)
        references institutions (id, society_id) on delete restrict,
      constraint fk_fee_structures_year foreign key (academic_year_id, institution_id)
        references academic_years (id, institution_id) on delete restrict,
      constraint fk_fee_structures_class foreign key (class_id, institution_id)
        references classes (id, institution_id) on delete restrict,
      constraint fk_fee_structures_section foreign key (section_id, class_id)
        references sections (id, class_id) on delete restrict,
      constraint uq_fee_structures_id_institution unique (id, institution_id),
      constraint uq_fee_structures_id_inst_year unique (id, institution_id, academic_year_id),
      constraint ck_fee_structures_status check (status in (0, 1)),
      constraint ck_fee_structures_total check (total_amount >= 0),
      constraint ck_fee_structures_count check (instalment_count between 1 and 12)
    )
  `.execute(db);
  await sql`
    create unique index uq_fee_structures_class on fee_structures (academic_year_id, class_id)
      where section_id is null and status = 1
  `.execute(db);
  await sql`
    create unique index uq_fee_structures_section on fee_structures (academic_year_id, section_id)
      where section_id is not null and status = 1
  `.execute(db);
  await sql`
    create index ix_fee_structures_class on fee_structures (institution_id, academic_year_id, class_id)
      where status = 1
  `.execute(db);

  await sql`
    create table fee_structure_categories (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      version integer not null default 1,
      status smallint not null default 1,
      society_id uuid not null,
      institution_id uuid not null,
      fee_structure_id uuid not null,
      category_name varchar(60) not null,
      amount numeric(12, 2) not null,
      discount_amount numeric(12, 2) not null default 0,
      display_order smallint not null default 0,
      constraint fk_fee_structure_categories_institution foreign key (institution_id, society_id)
        references institutions (id, society_id) on delete restrict,
      constraint fk_fee_structure_categories_structure foreign key (fee_structure_id, institution_id)
        references fee_structures (id, institution_id) on delete restrict,
      constraint uq_fee_structure_categories_id_institution unique (id, institution_id),
      constraint ck_fee_structure_categories_status check (status in (0, 1)),
      constraint ck_fee_structure_categories_name check (btrim(category_name) <> ''),
      constraint ck_fee_structure_categories_amount check (amount > 0),
      constraint ck_fee_structure_categories_discount check (discount_amount >= 0 and discount_amount <= amount)
    )
  `.execute(db);
  await sql`
    create unique index uq_fee_structure_categories_name
      on fee_structure_categories (fee_structure_id, lower(category_name)) where status = 1
  `.execute(db);

  await sql`
    create table fee_structure_instalments (
      fee_structure_id uuid not null,
      instalment_no smallint not null,
      society_id uuid not null,
      institution_id uuid not null,
      due_date date not null,
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      constraint pk_fee_structure_instalments primary key (fee_structure_id, instalment_no),
      constraint fk_fee_structure_instalments_institution foreign key (institution_id, society_id)
        references institutions (id, society_id) on delete restrict,
      constraint fk_fee_structure_instalments_structure foreign key (fee_structure_id, institution_id)
        references fee_structures (id, institution_id) on delete restrict,
      constraint ck_fee_structure_instalments_no check (instalment_no between 1 and 12)
    )
  `.execute(db);

  await sql`
    create table student_fee_accounts (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      version integer not null default 1,
      society_id uuid not null,
      institution_id uuid not null,
      academic_year_id uuid not null,
      student_enrolment_id uuid not null,
      fee_structure_id uuid not null,
      base_amount numeric(12, 2) not null,
      category_discount_amount numeric(12, 2) not null default 0,
      additional_concession_amount numeric(12, 2) not null default 0,
      concession_note varchar(500),
      total_payable_amount numeric(12, 2) not null,
      paid_amount numeric(12, 2) not null default 0,
      balance_amount numeric(12, 2) generated always as (total_payable_amount - paid_amount) stored,
      payment_status smallint generated always as (
        case
          when paid_amount >= total_payable_amount then 3
          when paid_amount > 0 then 2
          else 1
        end
      ) stored,
      account_status smallint not null default 1,
      constraint fk_student_fee_accounts_institution foreign key (institution_id, society_id)
        references institutions (id, society_id) on delete restrict,
      constraint fk_student_fee_accounts_enrolment foreign key (student_enrolment_id, institution_id)
        references student_enrolments (id, institution_id) on delete restrict,
      constraint fk_student_fee_accounts_enrolment_year foreign key (student_enrolment_id, academic_year_id)
        references student_enrolments (id, academic_year_id) on delete restrict,
      constraint fk_student_fee_accounts_structure
        foreign key (fee_structure_id, institution_id, academic_year_id)
        references fee_structures (id, institution_id, academic_year_id) on delete restrict,
      constraint uq_student_fee_accounts_enrolment unique (student_enrolment_id),
      constraint uq_student_fee_accounts_id_institution unique (id, institution_id),
      constraint uq_student_fee_accounts_id_inst_year unique (id, institution_id, academic_year_id),
      constraint ck_student_fee_accounts_status check (account_status in (0, 1)),
      constraint ck_student_fee_accounts_note check (concession_note is null or btrim(concession_note) <> ''),
      constraint ck_student_fee_accounts_money check (
        base_amount >= 0
        and category_discount_amount >= 0
        and additional_concession_amount >= 0
        and paid_amount >= 0
        and category_discount_amount <= base_amount
        and additional_concession_amount <= base_amount - category_discount_amount
        and paid_amount <= total_payable_amount
      ),
      constraint ck_student_fee_accounts_total check (
        total_payable_amount = base_amount - category_discount_amount - additional_concession_amount
      )
    ) with (fillfactor = 90)
  `.execute(db);
  await sql`
    create index ix_student_fee_accounts_structure on student_fee_accounts (fee_structure_id)
  `.execute(db);
  await sql`
    create index ix_student_fee_accounts_inst_year on student_fee_accounts (institution_id, academic_year_id)
      where account_status = 1
  `.execute(db);

  await sql`
    create table student_fee_account_lines (
      fee_account_id uuid not null,
      fee_structure_category_id uuid not null,
      society_id uuid not null,
      institution_id uuid not null,
      base_amount numeric(12, 2) not null,
      structure_discount_amount numeric(12, 2) not null default 0,
      student_discount_amount numeric(12, 2) not null default 0,
      net_amount numeric(12, 2) generated always as (
        base_amount - structure_discount_amount - student_discount_amount
      ) stored,
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      constraint pk_student_fee_account_lines primary key (fee_account_id, fee_structure_category_id),
      constraint fk_student_fee_account_lines_institution foreign key (institution_id, society_id)
        references institutions (id, society_id) on delete restrict,
      constraint fk_student_fee_account_lines_account foreign key (fee_account_id, institution_id)
        references student_fee_accounts (id, institution_id) on delete restrict,
      constraint fk_student_fee_account_lines_category foreign key (fee_structure_category_id, institution_id)
        references fee_structure_categories (id, institution_id) on delete restrict,
      constraint ck_student_fee_account_lines_money check (
        base_amount >= 0
        and structure_discount_amount >= 0
        and student_discount_amount >= 0
        and structure_discount_amount + student_discount_amount <= base_amount
      )
    )
  `.execute(db);

  await sql`
    create table student_fee_instalments (
      fee_account_id uuid not null,
      instalment_no smallint not null,
      society_id uuid not null,
      institution_id uuid not null,
      due_date date not null,
      amount_due numeric(12, 2) not null,
      amount_paid numeric(12, 2) not null default 0,
      is_amount_overridden boolean not null default false,
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      constraint pk_student_fee_instalments primary key (fee_account_id, instalment_no),
      constraint fk_student_fee_instalments_institution foreign key (institution_id, society_id)
        references institutions (id, society_id) on delete restrict,
      constraint fk_student_fee_instalments_account foreign key (fee_account_id, institution_id)
        references student_fee_accounts (id, institution_id) on delete restrict,
      constraint ck_student_fee_instalments_no check (instalment_no between 1 and 12),
      constraint ck_student_fee_instalments_money check (
        amount_due >= 0 and amount_paid >= 0 and amount_paid <= amount_due
      )
    )
  `.execute(db);
  await sql`
    create index ix_student_fee_instalments_unpaid_due on student_fee_instalments (institution_id, due_date)
      where amount_paid < amount_due
  `.execute(db);

  await sql`
    create table fee_receipts (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      society_id uuid not null,
      institution_id uuid not null,
      academic_year_id uuid not null,
      fee_account_id uuid not null,
      receipt_no varchar(80) not null,
      receipt_seq bigint not null,
      amount numeric(12, 2) not null,
      paid_date date not null,
      payment_mode smallint not null,
      reference_no varchar(100),
      note varchar(500),
      proof_file_id uuid,
      receipt_pdf_file_id uuid,
      receipt_snapshot jsonb not null,
      receipt_status smallint not null default 1,
      cancelled_at timestamptz,
      cancelled_by uuid references users (id),
      cancel_reason varchar(500),
      constraint fk_fee_receipts_institution foreign key (institution_id, society_id)
        references institutions (id, society_id) on delete restrict,
      constraint fk_fee_receipts_account foreign key (fee_account_id, institution_id, academic_year_id)
        references student_fee_accounts (id, institution_id, academic_year_id) on delete restrict,
      constraint fk_fee_receipts_proof foreign key (proof_file_id, society_id)
        references files (id, society_id) on delete restrict,
      constraint fk_fee_receipts_pdf foreign key (receipt_pdf_file_id, society_id)
        references files (id, society_id) on delete restrict,
      constraint uq_fee_receipts_id_institution unique (id, institution_id),
      constraint uq_fee_receipts_no unique (institution_id, receipt_no),
      constraint ck_fee_receipts_seq check (receipt_seq > 0),
      constraint ck_fee_receipts_amount check (amount > 0),
      constraint ck_fee_receipts_mode check (payment_mode between 1 and 4),
      constraint ck_fee_receipts_status check (receipt_status in (0, 1)),
      constraint ck_fee_receipts_reference check (reference_no is null or btrim(reference_no) <> ''),
      constraint ck_fee_receipts_cancel check (
        (receipt_status = 0) = (cancelled_at is not null)
        and (cancelled_at is null) = (cancelled_by is null)
        and (cancelled_at is null) = (cancel_reason is null)
      ),
      constraint ck_fee_receipts_reason check (cancel_reason is null or btrim(cancel_reason) <> '')
    )
  `.execute(db);
  await sql`
    create index ix_fee_receipts_account on fee_receipts (fee_account_id, paid_date desc)
  `.execute(db);
  await sql`
    create index ix_fee_receipts_inst_date on fee_receipts (institution_id, paid_date)
      where receipt_status = 1
  `.execute(db);
  await sql`
    create unique index uq_fee_receipts_seq on fee_receipts (institution_id, academic_year_id, receipt_seq)
  `.execute(db);
  await sql`
    create function fee_receipts_guard() returns trigger language plpgsql as $$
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
  `.execute(db);
  await sql`
    create trigger trg_fee_receipts_guard before update on fee_receipts
      for each row execute function fee_receipts_guard()
  `.execute(db);

  const tables = [
    'fee_structures',
    'fee_structure_categories',
    'fee_structure_instalments',
    'student_fee_accounts',
    'student_fee_account_lines',
    'student_fee_instalments',
    'fee_receipts',
  ];
  for (const table of ['fee_structures', 'fee_structure_categories', 'student_fee_accounts']) {
    await sql`
      create trigger ${sql.id(`trg_${table}_version`)} before update on ${sql.table(table)}
        for each row execute function bump_version()
    `.execute(db);
  }
  for (const table of tables) {
    await sql`
      create trigger ${sql.id(`trg_${table}_updated`)} before update on ${sql.table(table)}
        for each row execute function set_updated_at()
    `.execute(db);
  }

  const inScope = sql`
    society_id = app_current_society_id() and institution_id = any (app_current_institution_ids())
  `;
  for (const table of tables) {
    await sql`alter table ${sql.table(table)} enable row level security`.execute(db);
    await sql`alter table ${sql.table(table)} force row level security`.execute(db);
    await sql`
      create policy ${sql.id(`${table}_select`)} on ${sql.table(table)} for select using (${inScope})
    `.execute(db);
    await sql`
      create policy ${sql.id(`${table}_insert`)} on ${sql.table(table)}
        for insert with check (${inScope})
    `.execute(db);
    await sql`
      create policy ${sql.id(`${table}_update`)} on ${sql.table(table)} for update
        using (${inScope}) with check (${inScope})
    `.execute(db);
    // The plan, the lines and the instalments are rewritten as sets, so their rows may be deleted.
    if (
      [
        'fee_structure_instalments',
        'student_fee_account_lines',
        'student_fee_instalments',
      ].includes(table)
    ) {
      await sql`
        create policy ${sql.id(`${table}_delete`)} on ${sql.table(table)} for delete using (${inScope})
      `.execute(db);
    }
  }

  // A parent reads the fees of their own child, and the structure the child is billed through.
  await sql`
    create policy student_fee_accounts_select_child on student_fee_accounts for select using (
      app_current_role_code() = 5
      and student_enrolment_id in (
        select e.id from student_enrolments e where e.student_id = any (app_current_child_ids())
      )
    )
  `.execute(db);
  for (const table of ['student_fee_account_lines', 'student_fee_instalments', 'fee_receipts']) {
    await sql`
      create policy ${sql.id(`${table}_select_child`)} on ${sql.table(table)} for select using (
        app_current_role_code() = 5
        and fee_account_id in (
          select a.id from student_fee_accounts a
          where a.student_enrolment_id in (
            select e.id from student_enrolments e where e.student_id = any (app_current_child_ids())
          )
        )
      )
    `.execute(db);
  }
  await sql`
    create policy fee_structures_select_child on fee_structures for select using (
      app_current_role_code() = 5
      and id in (
        select a.fee_structure_id from student_fee_accounts a
        where a.student_enrolment_id in (
          select e.id from student_enrolments e where e.student_id = any (app_current_child_ids())
        )
      )
    )
  `.execute(db);
  await sql`
    create policy fee_structure_categories_select_child on fee_structure_categories for select using (
      app_current_role_code() = 5
      and fee_structure_id in (
        select a.fee_structure_id from student_fee_accounts a
        where a.student_enrolment_id in (
          select e.id from student_enrolments e where e.student_id = any (app_current_child_ids())
        )
      )
    )
  `.execute(db);

  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke delete, truncate on table fee_structures, fee_structure_categories, student_fee_accounts,
          fee_receipts from erp_app;
        revoke truncate on table fee_structure_instalments, student_fee_account_lines, student_fee_instalments
          from erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): the schools' fees and receipts live here.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the fee tables in production: they hold fees and receipts');
  }
  // The structure's and the categories' parent read policies read the accounts, so they go first.
  await sql`drop policy if exists fee_structures_select_child on fee_structures`.execute(db);
  await sql`drop policy if exists fee_structure_categories_select_child on fee_structure_categories`.execute(
    db,
  );
  await sql`drop table if exists fee_receipts`.execute(db);
  await sql`drop function if exists fee_receipts_guard()`.execute(db);
  await sql`drop table if exists student_fee_instalments`.execute(db);
  await sql`drop table if exists student_fee_account_lines`.execute(db);
  await sql`drop table if exists student_fee_accounts`.execute(db);
  await sql`drop table if exists fee_structure_instalments`.execute(db);
  await sql`drop table if exists fee_structure_categories`.execute(db);
  await sql`drop table if exists fee_structures`.execute(db);
}
