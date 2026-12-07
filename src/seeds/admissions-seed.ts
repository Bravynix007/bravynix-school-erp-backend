import { sql, type Kysely } from 'kysely';
import { classes, clearScope, scopeTo, seededYearId } from './academic-seed.js';
import { seededStaff } from './people-seed.js';
import { institutions } from './two-worlds.js';

const seedId = (n: number): string => `00000000-0000-7000-8000-${n.toString().padStart(12, '0')}`;

/** The seeded year's label in an enquiry number (`2026-27`), the same one the receipts use. */
const YEAR_LABEL = '2026-27';

/**
 * One open enquiry for every Institution, in its current year and for its first class, assigned to the first seeded
 * staff member of that Institution when it has one (a teacher then sees that enquiry and no other), and the counter
 * moved past its number so the next enquiry made through the API is number 2. Safe to run twice: rows are keyed by
 * their fixed IDs.
 */
export async function writeAdmissionsSeed(db: Kysely<unknown>): Promise<void> {
  if (db.isTransaction) return writeIn(db);
  await db.transaction().execute(writeIn);
}

async function writeIn(tx: Kysely<unknown>): Promise<void> {
  for (const [index, institution] of institutions.entries()) {
    const klass = classes.find((entry) => entry.institutionId === institution.id);
    if (!klass)
      throw new Error(`Seeded Institution ${institution.key} has no class for an enquiry`);
    const staff = seededStaff.find((entry) => entry.home.id === institution.id);
    const societyId = await scopeTo(tx, institution.id, `enquiry of ${institution.key}`);
    // Only an Owner or an Admin may write an enquiry, so the seed writes as an Owner.
    await sql`select set_config('app.role_code', '2', true)`.execute(tx);
    await sql`
      insert into admission_enquiries (id, society_id, institution_id, academic_year_id, enquiry_no,
        student_first_name, student_last_name, admission_for_class_id, student_country_code, student_phone, email,
        enquiry_source, enquiry_status, follow_up_date, assigned_staff_member_id)
      values (${seedId(7701 + index)}, ${societyId}, ${institution.id}, ${seededYearId(institution.key)},
        ${`ENQ/${YEAR_LABEL}/0001`}, 'Aarav', 'Menon', ${klass.id}, '91', '9876500100', 'aarav.parent@example.test',
        1, 2, '2026-12-20', ${staff?.id ?? null})
      on conflict (id) do nothing
    `.execute(tx);
    await sql`
      insert into number_sequences (sequence_type, society_id, institution_id, period_key, prefix, next_value)
      values (2, ${societyId}, ${institution.id}, ${YEAR_LABEL}, ${`ENQ/${YEAR_LABEL}/`}, 2)
      on conflict on constraint uq_number_sequences_scope do nothing
    `.execute(tx);
  }
  await clearScope(tx);
}
