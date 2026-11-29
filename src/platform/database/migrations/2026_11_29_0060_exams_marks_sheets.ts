import { sql, type Kysely } from 'kysely';

/**
 * Marks sheets (DDD 9.7, PRD 7.11 steps 5 and 6): `marks_sheets`, the marks of one paper and its life from Draft to
 * Locked, and `marks_sheet_lines`, one student's mark on it. Sensitivity C: only the Institution's own staff reach
 * them, and no parent policy exists (a parent reads published results, a later table).
 *
 * - A sheet names a paper of its own Institution and year (`fk_marks_sheets_paper`, onto the paper's
 *   `uq_exam_papers_id_inst_year`, DDD 9.4) and, optionally, the staff member who entered
 *   it, whose home Institution this is. `sheet_status` is 0 Cancelled, 1 Draft, 2 Submitted, 3 Locked; the stamps of the
 *   steps it has passed are set exactly when it has passed them (`ck_marks_sheets_submitted`, `_locked`, `_cancelled`).
 *   A Cancelled sheet keeps its lines and its stamps.
 * - A paper has at most one live sheet: Draft, Submitted or Locked (`uq_marks_sheets_active_paper`); a cancelled sheet
 *   frees the paper for a new Draft. `ix_marks_sheets_submitted` answers the admin's list of sheets to verify.
 * - A line is one student's enrolment on one sheet (primary key `(marks_sheet_id, student_enrolment_id)`): obtained marks
 *   (the column holds up to 9,999.99; a paper is marked out of 1,000 at most, so the API takes 0 to 1,000), or Absent with no marks (`ck_marks_sheet_lines_absent`: `is_absent` is exactly "no marks"). That
 *   the marks are at most the paper's maximum is checked by the application, and again at submit, as the paper's maximum
 *   lives on another row. Lines are replaced as a set while the sheet is Draft or Submitted, so the app role may delete
 *   them; a Cancelled or Locked sheet is never edited (application).
 * - Institution-level row-level security (DDD 15.3), no DELETE right on sheets.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table exam_papers
      add constraint uq_exam_papers_id_inst_year unique (id, institution_id, academic_year_id)
  `.execute(db);
  await sql`
    create table marks_sheets (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      version integer not null default 1,
      society_id uuid not null,
      institution_id uuid not null,
      academic_year_id uuid not null,
      exam_paper_id uuid not null,
      entered_by_staff_member_id uuid,
      sheet_status smallint not null default 1,
      submitted_at timestamptz,
      submitted_by uuid references users (id),
      locked_at timestamptz,
      locked_by uuid references users (id),
      cancelled_at timestamptz,
      cancelled_by uuid references users (id),
      cancel_reason varchar(500),
      constraint fk_marks_sheets_institution foreign key (institution_id, society_id)
        references institutions (id, society_id) on delete restrict,
      constraint fk_marks_sheets_paper
        foreign key (exam_paper_id, institution_id, academic_year_id)
        references exam_papers (id, institution_id, academic_year_id) on delete restrict,
      constraint fk_marks_sheets_entered_by foreign key (entered_by_staff_member_id, institution_id)
        references staff_members (id, home_institution_id) on delete restrict,
      constraint uq_marks_sheets_id_institution unique (id, institution_id),
      constraint ck_marks_sheets_status check (sheet_status in (0, 1, 2, 3)),
      constraint ck_marks_sheets_submitted check (
        (submitted_at is null) = (submitted_by is null)
        and (sheet_status not in (2, 3) or submitted_at is not null)
      ),
      constraint ck_marks_sheets_locked check (
        (locked_at is null) = (locked_by is null) and ((sheet_status = 3) = (locked_at is not null))
      ),
      constraint ck_marks_sheets_cancelled check (
        (cancelled_at is null) = (cancelled_by is null)
        and (cancelled_at is null) = (cancel_reason is null)
        and ((sheet_status = 0) = (cancelled_at is not null))
      ),
      constraint ck_marks_sheets_reason check (cancel_reason is null or btrim(cancel_reason) <> '')
    )
  `.execute(db);
  await sql`
    create unique index uq_marks_sheets_active_paper
      on marks_sheets (exam_paper_id) where sheet_status <> 0
  `.execute(db);
  await sql`
    create index ix_marks_sheets_submitted on marks_sheets (institution_id) where sheet_status = 2
  `.execute(db);
  await sql`
    create index ix_marks_sheets_year on marks_sheets (institution_id, academic_year_id, sheet_status)
  `.execute(db);
  await sql`
    create trigger trg_marks_sheets_updated before update on marks_sheets
      for each row execute function set_updated_at()
  `.execute(db);
  await sql`
    create trigger trg_marks_sheets_version before update on marks_sheets
      for each row execute function bump_version()
  `.execute(db);

  await sql`
    create table marks_sheet_lines (
      marks_sheet_id uuid not null,
      student_enrolment_id uuid not null,
      society_id uuid not null,
      institution_id uuid not null,
      obtained_marks numeric(6, 2),
      is_absent boolean not null default false,
      remarks varchar(255),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      updated_at timestamptz not null default now(),
      updated_by uuid references users (id),
      constraint pk_marks_sheet_lines primary key (marks_sheet_id, student_enrolment_id),
      constraint fk_marks_sheet_lines_sheet foreign key (marks_sheet_id, institution_id)
        references marks_sheets (id, institution_id) on delete restrict,
      constraint fk_marks_sheet_lines_enrolment foreign key (student_enrolment_id, institution_id)
        references student_enrolments (id, institution_id) on delete restrict,
      constraint ck_marks_sheet_lines_marks check (obtained_marks is null or obtained_marks >= 0),
      constraint ck_marks_sheet_lines_absent check (is_absent = (obtained_marks is null)),
      constraint ck_marks_sheet_lines_remarks check (remarks is null or btrim(remarks) <> '')
    )
  `.execute(db);
  await sql`
    create index ix_marks_sheet_lines_enrolment on marks_sheet_lines (student_enrolment_id)
  `.execute(db);
  await sql`
    create trigger trg_marks_sheet_lines_updated before update on marks_sheet_lines
      for each row execute function set_updated_at()
  `.execute(db);

  const inScope = sql`
    society_id = app_current_society_id() and institution_id = any (app_current_institution_ids())
  `;
  for (const table of ['marks_sheets', 'marks_sheet_lines']) {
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
  }
  await sql`
    create policy marks_sheet_lines_delete on marks_sheet_lines for delete using (${inScope})
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke delete, truncate on table marks_sheets from erp_app;
        revoke truncate on table marks_sheet_lines from erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): the schools' marks live here.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop marks_sheets in production: it holds the schools’ marks');
  }
  await sql`drop table if exists marks_sheet_lines`.execute(db);
  await sql`drop table if exists marks_sheets`.execute(db);
  await sql`alter table exam_papers drop constraint if exists uq_exam_papers_id_inst_year`.execute(
    db,
  );
}
