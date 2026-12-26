import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { newId } from '../../src/common/ids/ids.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { DatabaseService } from '../../src/platform/database/index.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { superAdminToken } from '../support/admin-token.js';
import { apiCaller } from '../support/api.js';
import { readAuditRows } from '../support/audit-rows.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit, succeeded } from '../support/school-kit.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const PATH = '/v1/platform/receipt-contacts';

const answered = (res: { status: number; body: { code?: string } }) => [res.status, res.body.code];

interface Contacts {
  email: string;
  phone: string | null;
  address: string | null;
  version: number;
  updatedBy: object | null;
}

const first = { email: 'accounts@bravynix.test', phone: '+91 90000 00000', address: '12 MG Road' };
const second = { email: 'billing@bravynix.test', phone: null, address: null };

/** The contact details of a receipt (PLT-74, PLT-75) and what each due keeps of them. */
describe('the contact details printed on a receipt', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let admin: string;
  let owner: SignedInPerson;
  let societyId: string;
  let institutionId: string;

  /** The one row is the platform's, not a test's: it is emptied again as the migration left it. */
  const forget = () =>
    ownerDb.transaction().execute(async (tx) => {
      await sql`alter table receipt_contacts no force row level security`.execute(tx);
      await sql`
        update receipt_contacts set email = null, phone = null, address = null, updated_by = null
      `.execute(tx);
      await sql`alter table receipt_contacts force row level security`.execute(tx);
    });

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    t = await createTestApp({ imports: [FixtureModule] });
    fixtures = new PlatformFixtures(t, ownerDb);
    api = apiCaller(t);
    kit = new SchoolKit(t, api);
    await forget();
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    await clearLoginState(ownerDb);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    societyId = await kit.society(admin);
    owner = await fixtures.owner(societyId);
    institutionId = await kit.institution(owner.token, categoryId);
    succeeded(
      await api('post', `/v1/platform/institutions/${institutionId}/price-rates`, admin, {
        ratePerStudentAmount: '50.00',
        effectiveFromDate: '2026-04-01',
      }),
      201,
      'rate',
    );
  });

  afterEach(async () => {
    await forget();
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  const updates = async () =>
    (await readAuditRows(ownerDb, sql`action = 'receipt_contacts.update'`)).length;
  const read = async () => (await api('get', PATH, admin)).body.data as unknown as Contacts;
  const save = (body: object, token = admin) => api('put', PATH, token, body);
  const saved = async (details: object) =>
    succeeded(await save({ ...details, version: (await read()).version }), 200, 'contacts');

  const paid = async () => {
    const res = await request(t.app.getHttpServer())
      .post('/v1/platform/dues')
      .set('Authorization', `Bearer ${admin}`)
      .set('Idempotency-Key', newId())
      .send({
        institutionId,
        periodStartDate: '2026-04-01',
        periodEndDate: '2027-03-31',
        studentCount: 10,
        studentCountNote: 'From the register',
      });
    expect(res.status).toBe(201);
    const id = res.body.data.id as string;
    succeeded(
      await api('post', `/v1/platform/dues/${id}/mark-paid`, admin, {
        version: 1,
        paidDate: '2026-05-10',
        paymentMode: 3,
      }),
      200,
      'paid',
    );
    return id;
  };

  /** What the due keeps, read past row-level security. */
  const kept = (id: string) =>
    ownerDb.transaction().execute(async (tx) => {
      await sql`alter table platform_dues no force row level security`.execute(tx);
      const { rows } = await sql<{
        email: string | null;
        phone: string | null;
        address: string | null;
      }>`
        select receipt_email as email, receipt_phone as phone, receipt_address as address
          from platform_dues where id = ${id}
      `.execute(tx);
      await sql`alter table platform_dues force row level security`.execute(tx);
      return rows[0];
    });

  it('are the configured ones until saved, and are saved by Super Admin under the version read', async () => {
    const configured = await read();
    const before = await updates();
    expect(configured).toMatchObject({ email: 'support@bravynix.com', address: null });

    const res = await save({ ...first, version: configured.version });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ ...first, version: configured.version + 1 });
    expect((res.body.data as unknown as Contacts).updatedBy).not.toBeNull();
    expect(await read()).toMatchObject(first);

    expect(answered(await save({ ...second, version: configured.version }))).toEqual([
      409,
      'VERSION_CONFLICT',
    ]);
    // The same again writes nothing.
    await saved(first);
    expect((await read()).version).toBe(configured.version + 1);
    expect(await updates()).toBe(before + 1);
  });

  it('refuses a detail that is not one, and anyone but Super Admin', async () => {
    const { version } = await read();
    for (const body of [
      { ...first, email: 'nobody' },
      { ...first, email: null },
      { ...first, phone: 'call us' },
      { ...first, address: '   ' },
      { email: first.email, version },
    ]) {
      expect(answered(await save({ version, ...body }))).toEqual([400, 'VALIDATION_FAILED']);
    }
    expect(answered(await save({ ...first, version }, owner.token))).toEqual([403, 'FORBIDDEN']);
    expect(answered(await api('get', PATH, owner.token))).toEqual([403, 'FORBIDDEN']);
    expect((await read()).version).toBe(version);
  });

  it('are kept by a due as they were when its receipt was issued, until it is issued again', async () => {
    await saved(first);
    const id = await paid();
    expect(await kept(id)).toEqual(first);

    await saved(second);
    expect(await kept(id)).toEqual(first);
    // A corrected payment is printed on the same receipt, with the same details.
    succeeded(
      await api('put', `/v1/platform/dues/${id}/payment`, admin, {
        version: 2,
        paidDate: '2026-05-09',
        paymentMode: 3,
      }),
      200,
      'corrected',
    );
    expect(await kept(id)).toEqual(first);
    expect((await api('get', `/v1/platform-dues/${id}/receipt`, owner.token)).status).toBe(200);
    expect(await paid().then(kept)).toEqual(second);

    expect((await api('delete', `/v1/platform/dues/${id}/receipt`, admin)).status).toBe(200);
    expect((await api('post', `/v1/platform/dues/${id}/receipt`, admin)).status).toBe(200);
    expect(await kept(id)).toEqual(second);
    expect((await api('get', `/v1/platform/dues/${id}/receipt`, admin)).status).toBe(200);

    const { version } = (await api('get', `/v1/platform/dues/${id}`, admin)).body
      .data as unknown as {
      version: number;
    };
    succeeded(
      await api('post', `/v1/platform/dues/${id}/undo-payment`, admin, { version }),
      200,
      'undone',
    );
    expect(await kept(id)).toEqual({ email: null, phone: null, address: null });
  });

  it('are read and changed by nobody but Super Admin in the database', async () => {
    const database = t.app.get(DatabaseService);
    const seen = await database.transaction(
      { personId: owner.person, roleCode: 2, societyId, institutionIds: [institutionId] },
      async (tx) => ({
        read: await tx.selectFrom('receipt_contacts').select('id').execute(),
        changed: await tx
          .updateTable('receipt_contacts')
          .set({ email: 'owner@school.test' })
          .returning('id')
          .execute(),
      }),
    );
    expect(seen).toEqual({ read: [], changed: [] });
  });
});
