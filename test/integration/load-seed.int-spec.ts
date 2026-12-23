import { Kysely, PostgresDialect, sql } from 'kysely';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { requireLoadDatabase, writeLoadSeed } from '../../src/seeds/load.js';
import { writeLoadSessions } from '../../src/seeds/load-sessions.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;

/** Thrown to end the transaction, so the load rows never stay in the shared test database. */
class Rollback extends Error {}

describe('the load test data (slice L1)', () => {
  let db: Kysely<unknown>;

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    db = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('is refused by the command in any database but its own', async () => {
    await expect(requireLoadDatabase(db)).rejects.toThrow(/only into school_erp_load/);
  });

  // A change of the schema that the writer has not followed fails here, not on the day of a load test.
  it('writes two small schools and signs in the people the test uses', async () => {
    await expect(
      db.transaction().execute(async (tx) => {
        const size = { institutions: 2, studentsPerInstitution: 31 };
        const data = await writeLoadSeed(tx, size, '2026-12-23');
        const file = await writeLoadSessions(tx, data, 's'.repeat(32), new Date());

        expect(data.parents).toHaveLength(62);
        expect(file.institutions.map((i) => [i.sectionIds.length, i.teachers.length])).toEqual([
          [2, 2],
          [2, 2],
        ]);
        expect(file.institutions.every((i) => i.feeAccountIds.length === 31)).toBe(true);

        await sql`select set_config('app.role_code', '1', true)`.execute(tx);
        const { rows } = await sql<{ students: number; tokens: number }>`
          select
            (select count(*)::int from students s
              join institutions i on i.id = s.institution_id and i.code like 'LTS%') as students,
            (select count(*)::int from refresh_tokens t
              join auth_sessions a on a.id = t.session_id
              join users u on u.id = a.user_id and u.email like '%@load.test') as tokens
        `.execute(tx);
        // The parents, an admin and two teachers a school, and the devices that open the app.
        expect(rows).toEqual([{ students: 62, tokens: file.parents.length + 6 + 2_000 }]);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  });
});
