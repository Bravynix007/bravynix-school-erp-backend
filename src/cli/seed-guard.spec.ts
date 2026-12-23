import { assertLocalServer, assertSeedable, type ServerQuery } from './seed-guard.js';

describe('assertSeedable', () => {
  it.each([
    'postgres://erp_migrator@localhost:5432/school_erp',
    'postgres://erp_migrator@127.0.0.1/school_erp_test',
    'postgres://erp_migrator@[::1]:5432/school_erp',
    'postgres://erp_migrator@postgres:5432/school_erp',
  ])('allows the local database %s', (url) => {
    expect(() => assertSeedable(url, 'development')).not.toThrow();
  });

  it('refuses a remote host even with NODE_ENV unset', () => {
    expect(() =>
      assertSeedable('postgres://erp_migrator@db.staging.example.in/school_erp', undefined),
    ).toThrow(/only local databases/);
  });

  it.each(['staging', 'production'])('refuses NODE_ENV=%s', (env) => {
    expect(() => assertSeedable('postgres://erp_migrator@localhost/school_erp', env)).toThrow(
      /refused in staging and production/,
    );
  });

  it('refuses a local-looking URL whose host parameter points at a socket', () => {
    expect(() =>
      assertSeedable(
        'postgresql://erp_migrator@localhost/school_erp?host=/cloudsql/project:asia-south1:db',
        'development',
      ),
    ).toThrow(/host parameter/);
  });
});

/** A server that answers the Cloud SQL question with `cloud`. */
function answering(cloud: unknown): ServerQuery {
  return {
    query: (text) => {
      expect(text).toContain('cloudsqlsuperuser');
      return Promise.resolve({ rows: [{ cloud }] });
    },
  };
}

describe('assertLocalServer', () => {
  it('allows a server without the Cloud SQL role', async () => {
    await expect(assertLocalServer(answering(false))).resolves.toBeUndefined();
  });

  it('refuses a Cloud SQL server, such as one reached through the Auth Proxy on localhost', async () => {
    await expect(assertLocalServer(answering(true))).rejects.toThrow(/Cloud SQL server/);
  });

  it('refuses when the answer is not a clear no', async () => {
    await expect(assertLocalServer({ query: () => Promise.resolve({ rows: [] }) })).rejects.toThrow(
      /Cloud SQL server/,
    );
  });
});
