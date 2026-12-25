import { Kysely, PostgresDialect, sql } from 'kysely';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';

/**
 * Empties the shared test database and migrates it again, for a test that deletes rows the other files seed by fixed
 * IDs and could not put back. `connectionString` is the table owner's, who also owns the schemas.
 */
export async function freshDatabase(connectionString: string): Promise<void> {
  const db = new Kysely<unknown>({
    dialect: new PostgresDialect({ pool: createPool(connectionString, 1, 600_000) }),
  });
  try {
    await sql`drop schema if exists maintenance cascade`.execute(db);
    await sql`drop schema public cascade`.execute(db);
    await sql`create schema public`.execute(db);
    await sql`grant usage on schema public to public`.execute(db);
  } finally {
    await db.destroy();
  }
  await runMigrations(connectionString, 'latest');
}
