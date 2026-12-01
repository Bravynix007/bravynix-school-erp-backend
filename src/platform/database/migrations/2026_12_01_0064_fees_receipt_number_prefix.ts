import { sql, type Kysely } from 'kysely';

/**
 * A receipt number starts with the Institution's code, which can be 50 characters long, then the year and a slash:
 * `<code>/2026-27/`. The counter keeps that prefix, so its column is widened to hold the longest one (DDD 9.1). Widening
 * a varchar never rewrites a stored value.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table number_sequences alter column prefix type varchar(80)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): a receipt counter may already hold a longer prefix.
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing to drop the length of number_sequences.prefix in production: it holds receipt number prefixes',
    );
  }
  await sql`alter table number_sequences alter column prefix type varchar(30)`.execute(db);
}
