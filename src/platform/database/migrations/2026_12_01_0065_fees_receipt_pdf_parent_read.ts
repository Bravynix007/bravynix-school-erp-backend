import { sql, type Kysely } from 'kysely';

/**
 * A parent downloads the PDF of a receipt of their own child (FEE-15, API design 10.21). `files_select_receipt_child`
 * lets a parent read the row of a receipt PDF (purpose 8) that a receipt of one of their children points at, and no
 * other file. The policy reads `fee_receipts`, which a parent may read for their own children only (migration 0063),
 * and no policy of `fee_receipts` reads `files`, so there is no recursion.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create policy files_select_receipt_child on files for select
      using (
        purpose = 8
        and app_current_role_code() = 5
        and id in (
          select r.receipt_pdf_file_id from fee_receipts r
          where r.receipt_pdf_file_id is not null
            and r.fee_account_id in (
              select a.id from student_fee_accounts a
              where a.student_enrolment_id in (
                select e.id from student_enrolments e
                where e.student_id = any (app_current_child_ids())
              )
            )
        )
      )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the receipt PDF parent read in production');
  }
  await sql`drop policy if exists files_select_receipt_child on files`.execute(db);
}
