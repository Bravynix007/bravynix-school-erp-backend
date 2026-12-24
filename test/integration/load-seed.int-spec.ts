import { Kysely, PostgresDialect, sql } from 'kysely';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { TokenService } from '../../src/platform/identity/token.service.js';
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
        const size = { institutions: 2, studentsPerInstitution: 81 };
        const data = await writeLoadSeed(tx, size, '2026-12-23');
        const secret = 's'.repeat(32);
        const file = await writeLoadSessions(tx, data, secret, new Date());

        // The first school is twice the size: six sections, the last of them in a second class.
        expect(data.parents).toHaveLength(243);
        expect(file.institutions.map((i) => [i.sectionIds.length, i.teachers.length])).toEqual([
          [6, 5],
          [3, 3],
        ]);
        expect(file.institutions.map((i) => i.feeAccountIds.length)).toEqual([162, 81]);

        // Read as the Owner of the Society that holds both schools.
        await sql`
          select set_config('app.role_code', '2', true),
            set_config('app.society_id', ${data.institutions[0]!.owner.societyId}, true),
            set_config('app.institution_ids', ${data.institutions.map((i) => i.id).join(',')}, true)
        `.execute(tx);
        const { rows } = await sql<{
          students: number;
          placements: number;
          promoted: number;
          tokens: number;
        }>`
          select
            (select count(*)::int from students s
              join institutions i on i.id = s.institution_id and i.code like 'LTS%') as students,
            (select count(*)::int from student_section_placements p
              join institutions i on i.id = p.institution_id and i.code like 'LTS%') as placements,
            (select count(*)::int from student_enrolments e
              join institutions i on i.id = e.institution_id and i.code like 'LTS%'
              where e.outcome = 1) as promoted,
            (select count(*)::int from refresh_tokens t
              join auth_sessions a on a.id = t.session_id
              join users u on u.id = a.user_id and u.email like '%@load.test') as tokens
        `.execute(tx);
        // Each student has this year and the year before, and the second class moved up from the first. The tokens
        // are the parents', an Owner's and an admin's a school, the teachers', and the devices' that open the app.
        expect(rows).toEqual([
          {
            students: 243,
            placements: 486,
            promoted: 12,
            tokens: file.parents.length + 4 + 8 + 2_000,
          },
        ]);

        // The office calls are made half as the Owner and half as the Institution's admin, each in their own role.
        const tokens = new TokenService(undefined, 'load', secret);
        const signedIn = async (token: string) => {
          const session = await sql<{ userId: string; roleCode: number }>`
            select a.user_id as "userId", a.active_role_code as "roleCode" from refresh_tokens t
            join auth_sessions a on a.id = t.session_id
            where t.token_hmac = ${tokens.refreshTokenHmac(token)}
          `.execute(tx);
          return session.rows[0];
        };
        for (const [i, institution] of file.institutions.entries()) {
          const { owner, admin } = data.institutions[i]!;
          expect(await signedIn(institution.owner)).toEqual({ userId: owner.userId, roleCode: 2 });
          expect(await signedIn(institution.admin)).toEqual({ userId: admin.userId, roleCode: 3 });
        }
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  });
});
