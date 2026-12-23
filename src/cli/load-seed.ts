import '../bootstrap/load-env.js';
import { writeFileSync } from 'node:fs';
import { Kysely, PostgresDialect } from 'kysely';
import { SystemClock } from '../common/time/clock.js';
import { createPool } from '../platform/database/database.service.js';
import { requireLoadDatabase, writeLoadSeed } from '../seeds/load.js';
import { writeLoadSessions } from '../seeds/load-sessions.js';
import { assertSeedable } from './seed-guard.js';

/**
 * `npm run load:seed` fills an empty `school_erp_load` database with made-up data and writes `load/data.json`, which
 * the load test reads (load/README.md). The database is reached as a local one (the copy's Cloud SQL through its proxy),
 * with the `OTP_HMAC_SECRET` the API under test runs with, so that the sign-in tokens it writes are accepted.
 */
async function main(): Promise<void> {
  const url = process.env.DATABASE_MIGRATION_URL;
  const secret = process.env.OTP_HMAC_SECRET;
  if (!url || !secret) throw new Error('Set DATABASE_MIGRATION_URL and OTP_HMAC_SECRET');
  assertSeedable(url, process.env.NODE_ENV);
  const size = {
    institutions: Number(process.env.LOAD_INSTITUTIONS ?? 20),
    studentsPerInstitution: Number(process.env.LOAD_STUDENTS ?? 750),
  };

  const clock = new SystemClock();
  const db = new Kysely<unknown>({
    dialect: new PostgresDialect({ pool: createPool(url, 1, 600_000) }),
  });
  try {
    await requireLoadDatabase(db);
    const { seed, file } = await db.transaction().execute(async (tx) => {
      const data = await writeLoadSeed(tx, size, clock.todayIst());
      return { seed: data, file: await writeLoadSessions(tx, data, secret, clock.now()) };
    });
    writeFileSync('load/data.json', JSON.stringify(file));
    console.log(
      `Made ${seed.institutions.length} Institutions, ${seed.parents.length} students in all; load/data.json is written.`,
    );
  } finally {
    await db.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
