/** Hosts a seed may write to: this machine and the docker compose service. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', 'postgres']);

/**
 * Seed data must never reach a shared database. NODE_ENV alone is not enough,
 * because it is easy to leave unset while DATABASE_URL points elsewhere, so
 * the database host must also be local (QA Phase 0 B12).
 */
export function assertSeedable(databaseUrl: string, nodeEnv: string | undefined): void {
  if (nodeEnv === 'staging' || nodeEnv === 'production') {
    throw new Error('Seeding is refused in staging and production');
  }
  let host: string;
  try {
    host = new URL(databaseUrl).hostname.toLowerCase();
  } catch {
    throw new Error('The database URL is not a valid URL');
  }
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(`Seeding is refused for database host "${host}": only local databases`);
  }
  // A `host` parameter replaces the host of the URL, as a Cloud SQL socket does (`?host=/cloudsql/…`).
  if (new URL(databaseUrl).searchParams.has('host')) {
    throw new Error('Seeding is refused for a URL with a host parameter: only local databases');
  }
}

/** Runs one query and answers its rows: a pg client, or a pool, will do. */
export interface ServerQuery {
  query(text: string): Promise<{ rows: Record<string, unknown>[] }>;
}

/**
 * The URL check cannot tell a laptop's own PostgreSQL from a Cloud SQL server reached through the Cloud SQL Auth Proxy,
 * which also listens on `localhost`. So the server itself is asked: every Cloud SQL instance has the role
 * `cloudsqlsuperuser`, and a local server has none. Called once connected, before anything is written.
 */
export async function assertLocalServer(server: ServerQuery): Promise<void> {
  const { rows } = await server.query(
    "select exists (select 1 from pg_roles where rolname = 'cloudsqlsuperuser') as cloud",
  );
  if (rows[0]?.['cloud'] !== false) {
    throw new Error('Seeding is refused on a Cloud SQL server: only local databases');
  }
}
