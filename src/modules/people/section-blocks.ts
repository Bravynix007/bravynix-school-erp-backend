import { sql } from 'kysely';
import type { BlockSection } from '../../common/auth/block-section.js';
import type { Tx } from '../../platform/database/index.js';

/**
 * Whether a section of people is blocked now. The blocks are rows the caller's own tenant may not read, so a definer
 * function answers (`app_section_blocked`, migrations 0075 and 0076); it answers `false` for a Society that is not the
 * caller's. The Society may be left out when the Institution is named: the repositories that read one Institution's
 * people know no more than that. Ask once for an Institution, not once for each person.
 */
export async function sectionBlocked(
  tx: Tx,
  where: { societyId?: string | null; institutionId: string | null },
  section: BlockSection,
): Promise<boolean> {
  const { rows } = await sql<{ blocked: boolean }>`
    select app_section_blocked(${where.societyId ?? null}::uuid, ${where.institutionId}::uuid, ${section}::smallint) as blocked
  `.execute(tx);
  return rows[0]?.blocked === true;
}
