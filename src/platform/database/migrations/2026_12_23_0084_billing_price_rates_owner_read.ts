import { sql, type Kysely } from 'kysely';

/**
 * Platform billing, part 5: a Society Owner reads the per-student rates of their own Society's Institutions (BIL-03;
 * PRD 3.2, 9.2), as migration 0012 left for the endpoint that needs it. The select policy of `institution_price_rates`
 * gains the Society rule for the Owner role only, as `platform_dues` did in 0016: an Institution Admin shares the
 * Owner's Society setting, so the policy names role 2, and Admins never see pricing (PRD 3.2). Writes stay Super
 * Admin's alone.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`drop policy if exists institution_price_rates_select on institution_price_rates`.execute(
    db,
  );
  await sql`
    create policy institution_price_rates_select on institution_price_rates for select
      using (
        app_is_super_admin()
        or (app_current_role_code() = 2 and society_id = app_current_society_id())
      )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the institution_price_rates owner read policy in production');
  }
  await sql`drop policy if exists institution_price_rates_select on institution_price_rates`.execute(
    db,
  );
  await sql`
    create policy institution_price_rates_select on institution_price_rates for select
      using (app_is_super_admin())
  `.execute(db);
}
