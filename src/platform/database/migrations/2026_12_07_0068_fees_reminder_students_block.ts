import { sql, type Kysely } from 'kysely';

/**
 * The fee reminders must not go to a parent whose Fees tab is refused. The students section of an Institution can be
 * blocked (a block on section 3 that is not lifted); the Fees tab of a child who has left and still owes then answers
 * 423 `SECTION_BLOCKED` (`app_children_owing`, which reads `access_blocks` for the child's Institution). The per-person
 * `app_active_blocks` counts a guardian only through an active student, so a parent whose only child has left was not
 * seen as blocked. `app_students_section_blocked(society, institution)` answers the Institution's block alone, as
 * `app_children_owing` does, with the caller's settings put back after (as the other definer functions of the access
 * blocks do); the reminder job runs under an Institution, which may not read `access_blocks` itself.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create function app_students_section_blocked(society uuid, institution uuid)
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
    $$
  `.execute(db);
  await sql`revoke all on function app_students_section_blocked(uuid, uuid) from public`.execute(
    db,
  );
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant execute on function app_students_section_blocked(uuid, uuid) to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): the reminders rely on this function.
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing to drop app_students_section_blocked in production: the fee reminders rely on it',
    );
  }
  await sql`drop function if exists app_students_section_blocked(uuid, uuid)`.execute(db);
}
