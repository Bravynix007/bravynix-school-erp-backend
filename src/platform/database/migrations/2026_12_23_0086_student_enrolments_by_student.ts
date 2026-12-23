import { sql, type Kysely } from 'kysely';

/**
 * An index on a student's enrolments, found by the load test (slice L1). The student list reads each student's latest
 * placement of a year whatever the enrolment's status, so it cannot use `uq_student_enrolments_student_year`, which
 * holds active enrolments only. Without this index every student on the list cost a read of the whole table.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // The table is small enough to index without CONCURRENTLY (DDD 19.4); give up rather than queue behind a long write.
  await sql`set local lock_timeout = '5s'`.execute(db);
  await sql`create index ix_student_enrolments_student on student_enrolments (student_id)`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop ix_student_enrolments_student in production');
  }
  await sql`drop index ix_student_enrolments_student`.execute(db);
}
