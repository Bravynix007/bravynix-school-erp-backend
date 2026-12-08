import { sql, type Kysely } from 'kysely';

/**
 * Whether a section of people is blocked, for the code that decides whom to tell. The blocks are rows the caller's own
 * tenant may not read (a block must stop the very person it concerns), so the answer comes from a definer function, as
 * `app_active_blocks` and `app_students_section_blocked` do. `section` is 1 Owners (a Society, no Institution), 2 staff
 * or 3 students (one Institution). The Society may be left out when the Institution is named. The caller's settings are
 * put back after the one read. BravyNix decided on 8 Dec 2026 that announcements skip people who are blocked, as the
 * fee reminders already do.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create function app_section_blocked(p_society uuid, p_institution uuid, p_section smallint)
      returns boolean
    language plpgsql volatile security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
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
    end;
    $$
  `.execute(db);
  await sql`revoke all on function app_section_blocked(uuid, uuid, smallint) from public`.execute(
    db,
  );
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant execute on function app_section_blocked(uuid, uuid, smallint) to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): announcements rely on this function.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop app_section_blocked in production: announcements rely on it');
  }
  await sql`drop function if exists app_section_blocked(uuid, uuid, smallint)`.execute(db);
}
