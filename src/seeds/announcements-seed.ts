import { sql, type Kysely } from 'kysely';
import { clearScope, scopeTo } from './academic-seed.js';
import { institutions, personaByKey } from './two-worlds.js';

const seedId = (n: number): string => `00000000-0000-7000-8000-${n.toString().padStart(12, '0')}`;

/** Who sent each Institution's announcement: the first Owner of its Society. */
const OWNER = { A: 'SO-A1', B: 'SO-B1' } as const;

/**
 * One announcement for every Institution ("All", from its Society's Owner), so a test can show an announcement is
 * read only inside its Society and Institution. Safe to run twice.
 */
export async function writeAnnouncementsSeed(db: Kysely<unknown>): Promise<void> {
  if (db.isTransaction) return writeIn(db);
  await db.transaction().execute(writeIn);
}

async function writeIn(tx: Kysely<unknown>): Promise<void> {
  for (const [index, institution] of institutions.entries()) {
    const societyId = await scopeTo(tx, institution.id, `announcement of ${institution.key}`);
    await sql`
      insert into announcements
        (id, created_by, society_id, institution_id, sender_role_code, sender_display_name, audience_type, title, body)
      values (${seedId(7001 + index)}, ${personaByKey(OWNER[institution.society]).id}, ${societyId},
        ${institution.id}, 2, 'The Owner', 1, 'Welcome back', 'A seeded announcement.')
      on conflict (id) do nothing
    `.execute(tx);
  }
  await clearScope(tx);
}
