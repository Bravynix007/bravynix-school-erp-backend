import { sql, type Kysely } from 'kysely';
import { clearScope, scopeTo } from './academic-seed.js';
import { institutions, personaByKey } from './two-worlds.js';

const seedId = (n: number): string => `00000000-0000-7000-8000-${n.toString().padStart(12, '0')}`;

/** Who made each Institution's banner: the first Owner of its Society. */
const OWNER = { A: 'SO-A1', B: 'SO-B1' } as const;

/**
 * One banner for every Institution, with the public picture it points at (a Ready file of purpose 11 whose object does not
 * exist: only its row is read), so a test can show a banner is read only inside its Society and Institution. Safe to run
 * twice: rows are keyed by their fixed IDs.
 */
export async function writeAdsSeed(db: Kysely<unknown>): Promise<void> {
  if (db.isTransaction) return writeIn(db);
  await db.transaction().execute(writeIn);
}

async function writeIn(tx: Kysely<unknown>): Promise<void> {
  for (const [index, institution] of institutions.entries()) {
    const societyId = await scopeTo(tx, institution.id, `banner of ${institution.key}`);
    const fileId = seedId(7501 + index);
    await sql`
      insert into files (id, society_id, institution_id, storage_bucket, object_key, purpose, content_type, size_bytes,
        file_status, confirmed_at, created_by)
      values (${fileId}, ${societyId}, ${institution.id}, 2,
        ${`public/${societyId}/${institution.id}/11/seeded`}, 11, 'image/jpeg', 1024, 2, now(),
        ${personaByKey(OWNER[institution.society]).id})
      on conflict (id) do nothing
    `.execute(tx);
    // Only an Owner or an Admin may write a banner, so the seed writes as the Society's Owner.
    await sql`select set_config('app.role_code', '2', true)`.execute(tx);
    await sql`
      insert into ad_banners (id, created_by, society_id, scope, institution_id, title, image_file_id, start_date, end_date)
      values (${seedId(7601 + index)}, ${personaByKey(OWNER[institution.society]).id}, ${societyId}, 2,
        ${institution.id}, 'Admissions open', ${fileId}, '2026-01-01', '2026-12-31')
      on conflict (id) do nothing
    `.execute(tx);
  }
  await clearScope(tx);
}
