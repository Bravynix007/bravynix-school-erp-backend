import { sql, type Kysely } from 'kysely';

/**
 * A parent still sees what is owed for a student who has left (product decision of 6 Dec 2026): `app_children_owing(person)`
 * lists the students a person guards who are no longer active (left the Institution, completed the last class, or another
 * reason; not one made by mistake) and whose open fee account still has a balance. It reads as `app_children` does (each
 * child under the child's own Society and Institution, the caller's settings put back after), and answers the same
 * columns. The student's own rows (`students_select_child` and the rest) are keyed on the child's ID alone, so
 * once the request names the child no policy has to change. The child is listed for the Fees tab only: every other
 * request about the child stays a 404.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create function app_children_owing(person uuid)
      returns table (
        student_id uuid, society_id uuid, institution_id uuid, institution_name text,
        first_name text, last_name text, photo_file_id uuid,
        child_blocked boolean, students_blocked boolean
      )
    language plpgsql volatile security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
    declare
      caller_role text := current_setting('app.role_code', true);
      caller_person text := current_setting('app.person_id', true);
      caller_society text := current_setting('app.society_id', true);
      caller_institutions text := current_setting('app.institution_ids', true);
      link record;
    begin
      perform set_config('app.role_code', '1', true);
      perform set_config('app.person_id', person::text, true);
      for link in
        select g.student_id as sid, g.society_id as soc, g.institution_id as inst
        from student_guardians g
        where g.user_id = person and g.status = 1
        order by g.created_at, g.id
      loop
        perform set_config('app.society_id', link.soc::text, true);
        perform set_config('app.institution_ids', link.inst::text, true);
        return query
          select st.id, st.society_id, st.institution_id, i.name::text,
            st.first_name::text, st.last_name::text, st.photo_file_id,
            st.access_blocked_at is not null,
            exists (
              select 1 from access_blocks b
              where b.society_id = st.society_id and b.institution_id = st.institution_id
                and b.section = 3 and b.lifted_at is null
            )
          from students st
          join institutions i on i.id = st.institution_id and i.status = 1
          join societies s on s.id = st.society_id and s.status = 1
          where st.id = link.sid
            and st.status = 0
            and st.inactive_reason in (1, 3, 4)
            and exists (
              select 1
              from student_fee_accounts a
              join student_enrolments e on e.id = a.student_enrolment_id
              where e.student_id = st.id and a.account_status = 1 and a.balance_amount > 0
            );
      end loop;
      perform set_config('app.role_code', coalesce(caller_role, ''), true);
      perform set_config('app.person_id', coalesce(caller_person, ''), true);
      perform set_config('app.society_id', coalesce(caller_society, ''), true);
      perform set_config('app.institution_ids', coalesce(caller_institutions, ''), true);
    end;
    $$
  `.execute(db);
  await sql`revoke all on function app_children_owing(uuid) from public`.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant execute on function app_children_owing(uuid) to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): sign-in of parents relies on this function.
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing to drop app_children_owing in production: parent sign-in relies on it',
    );
  }
  await sql`drop function if exists app_children_owing(uuid)`.execute(db);
}
