import { sql, type Kysely } from 'kysely';

/**
 * Published results (DDD 9.7, PRD 7.11 step 7): `result_publications`, the publishing of one exam's result for one
 * section, and `published_results`, each student's result frozen at that moment, so that a later change to the grade
 * bands never alters a report card (M10). Sensitivity C: only the Institution's own staff reach them here; the parent
 * read policy comes with the endpoint that reads them (EXM-23).
 *
 * - A publication names an exam of its own year (`fk_result_publications_exam`, onto `uq_exams_id_inst_year`) and a
 *   section of its own Institution. `publication_status` is 1 Published or 0 Withdrawn; the withdrawal stamps are set
 *   exactly when it is withdrawn (`ck_result_publications_withdrawn`). A withdrawn row stays as history and a
 *   re-publish adds a new one, so an exam's section has at most one live publication (`uq_result_publications_live`).
 * - A frozen result is one student's enrolment on one publication (primary key `(result_publication_id,
 *   student_enrolment_id)`): the totals, the percentage, the grade and the pass, and `subject_results`, one element per
 *   paper with the subject, maximum, passing marks, marks, Absent flag and the "Verified By" name. Nothing about it
 *   changes once written: `published_results` gives the app role no UPDATE and no DELETE right, and
 *   `result_publications` only the update of a withdrawal (its status and stamps), so the counts, the average, the
 *   exam, the section and who published and when cannot be rewritten (42501) and neither table can be deleted from.
 * - Institution-level row-level security (DDD 15.3).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table result_publications (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      created_by uuid references users (id),
      society_id uuid not null,
      institution_id uuid not null,
      academic_year_id uuid not null,
      exam_id uuid not null,
      section_id uuid not null,
      publication_status smallint not null default 1,
      published_at timestamptz not null default now(),
      published_by uuid not null references users (id),
      withdrawn_at timestamptz,
      withdrawn_by uuid references users (id),
      withdraw_reason varchar(500),
      total_students integer not null,
      passed_students integer not null,
      class_average_percentage numeric(5, 2),
      constraint fk_result_publications_institution foreign key (institution_id, society_id)
        references institutions (id, society_id) on delete restrict,
      constraint fk_result_publications_exam foreign key (exam_id, institution_id, academic_year_id)
        references exams (id, institution_id, academic_year_id) on delete restrict,
      constraint fk_result_publications_section foreign key (section_id, institution_id)
        references sections (id, institution_id) on delete restrict,
      constraint uq_result_publications_id_institution unique (id, institution_id),
      constraint ck_result_publications_status check (publication_status in (0, 1)),
      constraint ck_result_publications_withdrawn check (
        (withdrawn_at is null) = (withdrawn_by is null)
        and (withdrawn_at is null) = (withdraw_reason is null)
        and ((publication_status = 0) = (withdrawn_at is not null))
      ),
      constraint ck_result_publications_reason check (
        withdraw_reason is null or btrim(withdraw_reason) <> ''
      ),
      constraint ck_result_publications_counts check (
        total_students >= 0 and passed_students >= 0 and passed_students <= total_students
      ),
      constraint ck_result_publications_average check (
        class_average_percentage is null or class_average_percentage between 0 and 100
      )
    )
  `.execute(db);
  await sql`
    create unique index uq_result_publications_live
      on result_publications (exam_id, section_id) where publication_status = 1
  `.execute(db);
  await sql`
    create index ix_result_publications_section
      on result_publications (section_id, academic_year_id) where publication_status = 1
  `.execute(db);

  await sql`
    create table published_results (
      result_publication_id uuid not null,
      student_enrolment_id uuid not null,
      society_id uuid not null,
      institution_id uuid not null,
      total_obtained numeric(8, 2) not null,
      total_max integer not null,
      percentage numeric(5, 2) not null,
      grade_name varchar(20),
      is_passed boolean not null,
      subject_results jsonb not null,
      created_at timestamptz not null default now(),
      constraint pk_published_results primary key (result_publication_id, student_enrolment_id),
      constraint fk_published_results_publication foreign key (result_publication_id, institution_id)
        references result_publications (id, institution_id) on delete restrict,
      constraint fk_published_results_enrolment foreign key (student_enrolment_id, institution_id)
        references student_enrolments (id, institution_id) on delete restrict,
      constraint ck_published_results_totals check (
        total_obtained >= 0 and total_max > 0 and percentage between 0 and 100
      ),
      constraint ck_published_results_subjects check (jsonb_typeof(subject_results) = 'array')
    )
  `.execute(db);
  await sql`
    create index ix_published_results_enrolment on published_results (student_enrolment_id)
  `.execute(db);

  const inScope = sql`
    society_id = app_current_society_id() and institution_id = any (app_current_institution_ids())
  `;
  for (const table of ['result_publications', 'published_results']) {
    await sql`alter table ${sql.table(table)} enable row level security`.execute(db);
    await sql`alter table ${sql.table(table)} force row level security`.execute(db);
    await sql`
      create policy ${sql.id(`${table}_select`)} on ${sql.table(table)} for select using (${inScope})
    `.execute(db);
    await sql`
      create policy ${sql.id(`${table}_insert`)} on ${sql.table(table)}
        for insert with check (${inScope})
    `.execute(db);
  }
  await sql`
    create policy result_publications_update on result_publications for update
      using (${inScope}) with check (${inScope})
  `.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke update, delete, truncate on table result_publications, published_results from erp_app;
        grant update (publication_status, withdrawn_at, withdrawn_by, withdraw_reason)
          on table result_publications to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): the schools' published report cards live here.
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing to drop result_publications in production: it holds the schools’ published results',
    );
  }
  await sql`drop table if exists published_results`.execute(db);
  await sql`drop table if exists result_publications`.execute(db);
}
