import { sql, type Kysely } from 'kysely';

/**
 * How many people an Institution has, for Super Admin (API design 10.4n, asked
 * for by the owner on 27 Dec 2026): PLT-01, PLT-02, PLT-04, PLT-19, PLT-45 and
 * the automatic count of a platform due (PLT-24, PLT-26).
 *
 * A Super Admin's tenant reads no student or staff row (DDD 15.3), and a list
 * spans many Societies, so the figures come from one definer function: two
 * numbers for each Institution asked about, and nothing about who they are. It
 * runs as the table owner, whom the `_sweeper_select` policies of both tables
 * let read every row, and refuses every role but Super Admin.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create function maintenance.head_counts(p_institution_ids uuid[])
    returns table (institution_id uuid, students integer, staff integer)
    language plpgsql stable
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $$
    begin
      if current_setting('app.role_code', true) is distinct from '1' then
        raise exception 'Only Super Admin counts the people of any Institution'
          using errcode = '42501';
      end if;
      return query
        select a.id,
               (select count(*)::integer from public.students s
                 where s.institution_id = a.id and s.status = 1),
               (select count(*)::integer from public.staff_members m
                 where m.home_institution_id = a.id and m.status = 1)
          from unnest(p_institution_ids) as a(id);
    end;
    $$
  `.execute(db);
  await sql`revoke all on function maintenance.head_counts(uuid[]) from public`.execute(db);
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant execute on function maintenance.head_counts(uuid[]) to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the head count function in production');
  }
  await sql`drop function if exists maintenance.head_counts(uuid[])`.execute(db);
}
