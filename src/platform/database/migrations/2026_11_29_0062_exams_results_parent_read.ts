import { sql, type Kysely } from 'kysely';

/**
 * Published results, part 2 (API design 10.16, EXM-23): a parent reads the published results of their own child (role
 * 5), and nothing of any classmate. Both policies read the children one request carries (`app_current_child_ids()`,
 * migration 0043):
 * - `published_results`: the frozen rows of the child's own enrolments, of a publication that is still Published; a
 *   withdrawn publication disappears for the parent at once, in the database and not only in the endpoint;
 * - `result_publications`: the live publications of the sections the child sits or sat in, which the frozen rows join
 *   to. A publication shows its counts and its class average, which the endpoint never answers to a parent.
 *
 * The enrolments and the placements are read through their own child policies, so a policy never reads the table it
 * guards, and the two new ones do not read each other (the one on `published_results` names the publications by their
 * section policy, which names no frozen row). Nothing is written: the tables have no INSERT, UPDATE or DELETE policy
 * for role 5.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create policy result_publications_select_child on result_publications for select
      using (
        app_current_role_code() = 5
        and publication_status = 1
        and section_id in (
          select p.section_id
          from student_section_placements p
          join student_enrolments e on e.id = p.student_enrolment_id
          where e.student_id = any (app_current_child_ids())
        )
      )
  `.execute(db);
  await sql`
    create policy published_results_select_child on published_results for select
      using (
        app_current_role_code() = 5
        and student_enrolment_id in (
          select e.id from student_enrolments e where e.student_id = any (app_current_child_ids())
        )
        and result_publication_id in (
          select r.id from result_publications r where r.publication_status = 1
        )
      )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the published results parent read in production');
  }
  await sql`drop policy if exists published_results_select_child on published_results`.execute(db);
  await sql`drop policy if exists result_publications_select_child on result_publications`.execute(
    db,
  );
}
