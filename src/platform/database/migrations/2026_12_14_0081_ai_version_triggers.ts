import { sql, type Kysely } from 'kysely';

/**
 * `ai_reports` and `ai_institution_settings` carry a `version` that a client sends back with every change (API design
 * 14.3, PLT-36 and PLT-47), but migration 0079 gave them only the `updated_at` trigger, so the version never moved
 * and a stale screen would have passed the check. This adds the foundation's `bump_version()` trigger to both, the way
 * every other versioned table has it (DDD 5.2).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create trigger trg_ai_reports_version before update on ai_reports
      for each row execute function bump_version()
  `.execute(db);
  await sql`
    create trigger trg_ai_institution_settings_version before update on ai_institution_settings
      for each row execute function bump_version()
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the AI version triggers in production');
  }
  await sql`drop trigger if exists trg_ai_institution_settings_version on ai_institution_settings`.execute(
    db,
  );
  await sql`drop trigger if exists trg_ai_reports_version on ai_reports`.execute(db);
}
