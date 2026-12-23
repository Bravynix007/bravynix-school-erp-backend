import { SCENARIOS, seedScenario } from './seed-runner.js';

/** A server that says it is Cloud SQL; any other statement fails the test. */
const cloudServer = vi.hoisted(() => ({
  query: vi.fn<(text: string) => Promise<{ rows: { cloud: boolean }[] }>>((text) =>
    text.includes('cloudsqlsuperuser')
      ? Promise.resolve({ rows: [{ cloud: true }] })
      : Promise.reject(new Error(`unexpected statement: ${text}`)),
  ),
  connect: vi.fn<() => Promise<never>>(() => Promise.reject(new Error('no connection expected'))),
  end: vi.fn<() => Promise<void>>(() => Promise.resolve()),
}));
vi.mock('../platform/database/database.service.js', () => ({ createPool: () => cloudServer }));

describe('seedScenario', () => {
  it('knows the two-worlds and demo scenarios', () => {
    expect(Object.keys(SCENARIOS).toSorted()).toEqual(['demo', 'two-worlds']);
  });

  it('refuses a scenario it does not know, before it connects anywhere', async () => {
    await expect(
      seedScenario('nope', 'postgres://erp_migrator@localhost/school_erp', 'development'),
    ).rejects.toThrow(/Unknown scenario "nope"/);
  });

  it.each(['two-worlds', 'demo'])('refuses a remote database for %s', async (name) => {
    await expect(
      seedScenario(name, 'postgres://erp_migrator@db.example.in/school_erp', 'development'),
    ).rejects.toThrow(/only local databases/);
  });

  it('asks the server whether it is Cloud SQL and stops before writing anything', async () => {
    await expect(
      seedScenario('two-worlds', 'postgres://erp_migrator@localhost/school_erp', 'development'),
    ).rejects.toThrow(/refused on a Cloud SQL server/);
    expect(cloudServer.query).toHaveBeenCalledTimes(1);
    expect(cloudServer.connect).not.toHaveBeenCalled();
  });

  it('refuses production for the demo', async () => {
    await expect(
      seedScenario('demo', 'postgres://erp_migrator@localhost/school_erp', 'production'),
    ).rejects.toThrow(/refused in staging and production/);
  });

  it('keeps every demo email on a reserved domain, so nothing can be delivered', async () => {
    const { people } = await import('../seeds/demo.js');
    for (const p of people) expect(p.email).toMatch(/@demo\.test$/);
  });
});
