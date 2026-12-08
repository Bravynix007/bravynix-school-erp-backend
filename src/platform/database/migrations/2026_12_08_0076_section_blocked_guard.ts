import { sql, type Kysely } from 'kysely';

/**
 * The two definer functions that answer "is this section blocked" (`app_section_blocked`, 0075, and
 * `app_students_section_blocked`, 0068) read blocks the caller's own tenant may not read, for the Society and
 * Institution they are given. They did not check that the Society is the caller's, so a tenant of one Society could ask
 * about another's blocks (code review of PR 131, as 0011 forbids for the other definer functions). Both now answer
 * `false` unless the Society, named or taken from the Institution, is the caller's `app.society_id`; Super Admin
 * (`app.role_code` 1) may ask about any. The rest of each function is as it was.
 */
const answer = (guard: boolean) => `
    declare
      caller_role text := current_setting('app.role_code', true);
      caller_society text := current_setting('app.society_id', true);
      caller_institutions text := current_setting('app.institution_ids', true);
      resolved uuid := p_society;
      blocked boolean;
    begin
      if resolved is null and p_institution is not null then
        select i.society_id into resolved from institutions i where i.id = p_institution;
      end if;
      if resolved is null then
        return false;
      end if;
      ${
        guard
          ? `if caller_role is distinct from '1' and caller_society is distinct from resolved::text then
        return false;
      end if;`
          : ''
      }
      perform set_config('app.role_code', '1', true);
      perform set_config('app.society_id', resolved::text, true);
      perform set_config(
        'app.institution_ids',
        coalesce((select string_agg(i.id::text, ',') from institutions i where i.society_id = resolved), ''),
        true
      );
      select exists (
        select 1 from access_blocks b
        where b.society_id = resolved and b.section = p_section and b.lifted_at is null
          and b.institution_id is not distinct from p_institution
      ) into blocked;
      perform set_config('app.role_code', coalesce(caller_role, ''), true);
      perform set_config('app.society_id', coalesce(caller_society, ''), true);
      perform set_config('app.institution_ids', coalesce(caller_institutions, ''), true);
      return blocked;
    end;`;

const section = (guard: boolean) => `
    create or replace function app_section_blocked(p_society uuid, p_institution uuid, p_section smallint)
      returns boolean
    language plpgsql volatile security definer
    set search_path = pg_catalog, public, pg_temp
    as $$${answer(guard)}
    $$`;

/** The old function of the fee reminders asks the same of section 3, so it now only asks the newer one. */
const students = (guard: boolean) =>
  guard
    ? `
    create or replace function app_students_section_blocked(society uuid, institution uuid)
      returns boolean
    language sql volatile security definer
    set search_path = pg_catalog, public, pg_temp
    as $$ select app_section_blocked(society, institution, 3::smallint) $$`
    : `
    create or replace function app_students_section_blocked(society uuid, institution uuid)
      returns boolean
    language plpgsql volatile security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
    declare
      caller_role text := current_setting('app.role_code', true);
      caller_society text := current_setting('app.society_id', true);
      caller_institutions text := current_setting('app.institution_ids', true);
      blocked boolean;
    begin
      perform set_config('app.role_code', '1', true);
      perform set_config('app.society_id', society::text, true);
      perform set_config('app.institution_ids', institution::text, true);
      select exists (
        select 1 from access_blocks b
        where b.society_id = society and b.institution_id = institution
          and b.section = 3 and b.lifted_at is null
      ) into blocked;
      perform set_config('app.role_code', coalesce(caller_role, ''), true);
      perform set_config('app.society_id', coalesce(caller_society, ''), true);
      perform set_config('app.institution_ids', coalesce(caller_institutions, ''), true);
      return blocked;
    end;
    $$`;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql.raw(section(true)).execute(db);
  await sql.raw(students(true)).execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): the guard is a security rule.
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing to drop the Society guard of the section-blocked functions in production',
    );
  }
  await sql.raw(students(false)).execute(db);
  await sql.raw(section(false)).execute(db);
}
