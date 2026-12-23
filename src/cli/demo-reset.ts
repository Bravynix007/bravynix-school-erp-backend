import { existsSync } from 'node:fs';
import pg from 'pg';
import { runMigrations } from '../platform/database/migrator.js';
import { DEMO_DATABASE, demoResetTargets, withDatabase } from './demo-targets.js';
import { assertLocalServer } from './seed-guard.js';
import { seedScenario } from './seed-runner.js';

/**
 * `npm run demo:reset` drops the demo database, builds it again and writes the demo scenario, so a demo can always
 * start from the same clean state. It touches only `school_erp_demo` on a local server, and only as the database
 * administrator named by `DEMO_ADMIN_URL` (default: the `postgres` user of docker compose).
 */
async function main(): Promise<void> {
  if (existsSync('demo.env')) process.loadEnvFile('demo.env');
  const { migrationUrl, adminUrl } = demoResetTargets(process.env);

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await assertLocalServer(admin);
    await admin.query(`drop database if exists ${DEMO_DATABASE} with (force)`);
    await admin.query(`create database ${DEMO_DATABASE} owner erp_migrator`);
  } finally {
    await admin.end();
  }
  // The schema belongs to the migration user, and the app user may connect (the same setup as docker/postgres/init.sql).
  const inside = new pg.Client({ connectionString: withDatabase(adminUrl, DEMO_DATABASE) });
  await inside.connect();
  try {
    await inside.query('alter schema public owner to erp_migrator');
    await inside.query(`grant connect on database ${DEMO_DATABASE} to erp_app`);
  } finally {
    await inside.end();
  }

  const { error } = await runMigrations(migrationUrl, 'latest');
  if (error) throw error;
  for (const line of await seedScenario('demo', migrationUrl, process.env.NODE_ENV))
    console.log(line);
  console.log(
    `\nThe demo database ${DEMO_DATABASE} is ready. Start the API with: npm run demo:api`,
  );
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
