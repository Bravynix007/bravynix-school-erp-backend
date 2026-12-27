import { sql, type Kysely } from 'kysely';

/**
 * People, part 12 (DDD 9.12, API design 10.8): an import of staff, and a run that only checks a file.
 *
 * - `import_runs.import_type`: 1 Students, 2 Staff. A student run joins an academic year; a staff run has none.
 * - `check_only`: the worker reads the file and reports what a run would do, and adds nobody. `imported_rows` of such
 *   a run counts the rows that would be added.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table import_runs
      add column check_only boolean not null default false,
      alter column academic_year_id drop not null,
      drop constraint ck_import_runs_type,
      add constraint ck_import_runs_type check (import_type in (1, 2)),
      add constraint ck_import_runs_type_year check ((import_type = 1) = (academic_year_id is not null))
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop staff imports in production');
  }
  await sql`delete from import_runs where import_type <> 1`.execute(db);
  await sql`
    alter table import_runs
      drop constraint ck_import_runs_type_year,
      drop constraint ck_import_runs_type,
      add constraint ck_import_runs_type check (import_type = 1),
      alter column academic_year_id set not null,
      drop column check_only
  `.execute(db);
}
