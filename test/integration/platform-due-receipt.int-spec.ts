import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { newId } from '../../src/common/ids/ids.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { superAdminToken } from '../support/admin-token.js';
import { apiCaller } from '../support/api.js';
import { readAuditRows } from '../support/audit-rows.js';
import { clearBlocks, setBlock } from '../support/blocks.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit, succeeded } from '../support/school-kit.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const RECEIPT = 16;

const answered = (res: { status: number; body: { code?: string } }) => [res.status, res.body.code];

interface Due {
  dueStatus: number;
  version: number;
  paidDate: string | null;
  paymentMode: number | null;
  paymentReference: string | null;
  paymentProof: object | null;
  receipt: { issuedAt: string; withdrawnAt: string | null } | null;
}

/**
 * The receipt of a paid platform due (BIL-04, PLT-68, PLT-69, PLT-72) and putting a wrong payment right (PLT-70,
 * PLT-71): the Society's Owner reads the receipt, Super Admin corrects, takes back or undoes.
 */
describe('the receipt of a platform due', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let admin: string;
  let owner: SignedInPerson;
  let otherOwner: SignedInPerson;
  let societyId: string;
  let institutionId: string;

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
    otherOwner = await fixtures.owner(await kit.society(admin));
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
    await clearBlocks(ownerDb);
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  /** A Due due of 500.00 for the Institution. */
  const due = async () => {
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
    return res.body.data.id as string;
  };
  const pay = (id: string, version = 1) =>
    api('post', `/v1/platform/dues/${id}/mark-paid`, admin, {
      version,
      paidDate: '2026-05-10',
      paymentMode: 3,
      paymentReference: 'UPI 1',
    });
  const paid = async () => {
    const id = await due();
    succeeded(await pay(id), 200, 'paid');
    return id;
  };
  const read = async (id: string) =>
    (await api('get', `/v1/platform/dues/${id}`, admin)).body.data as unknown as Due;
  const receiptOf = (id: string, token = owner.token) =>
    api('get', `/v1/platform-dues/${id}/receipt`, token);
  const adminReceipt = (id: string) => api('get', `/v1/platform/dues/${id}/receipt`, admin);
  const takeBack = (id: string) => api('delete', `/v1/platform/dues/${id}/receipt`, admin);
  const issue = (id: string) => api('post', `/v1/platform/dues/${id}/receipt`, admin);
  const correct = (id: string, body: object) =>
    api('put', `/v1/platform/dues/${id}/payment`, admin, body);
  const undo = (id: string, version: number) =>
    api('post', `/v1/platform/dues/${id}/undo-payment`, admin, { version });
  const available = async (id: string) =>
    (
      (await api('get', `/v1/platform-dues/${id}`, owner.token)).body.data as unknown as {
        receiptAvailable: boolean;
      }
    ).receiptAvailable;
  const actions = async (id: string) =>
    (
      await readAuditRows<{ action: string }>(
        ownerDb,
        sql`entity_id = ${id} and entity_type = 'platform_due'`,
      )
    ).map((row) => row.action);

  /** The PDF behind a link the local store gave. */
  const fetched = async (url: string) =>
    request(t.app.getHttpServer())
      .get(new URL(url).pathname)
      .buffer(true)
      .parse((res, done) => {
        const parts: Buffer[] = [];
        res.on('data', (part: Buffer) => parts.push(part));
        res.on('end', () => done(null, Buffer.concat(parts)));
      });

  it('gives the Owner of the Society a PDF of a paid due, under a name from its invoice', async () => {
    const id = await paid();
    expect(await available(id)).toBe(true);
    const res = await receiptOf(id);
    expect(res.status).toBe(200);
    const links = res.body.data as unknown as { downloadUrl: string; contentType: string };
    expect(links.contentType).toBe('application/pdf');
    const download = await fetched(links.downloadUrl);
    expect(download.status).toBe(200);
    expect((download.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect(download.headers['content-disposition']).toContain('receipt-BNX-');
    expect((await adminReceipt(id)).status).toBe(200);
  });

  it('is still given while the Society’s Owners are blocked, and once the Institution is deactivated', async () => {
    const id = await paid();
    await setBlock(ownerDb, societyId, null, 1, true);
    expect((await receiptOf(id)).status).toBe(200);
    await clearBlocks(ownerDb);
    expect((await api('delete', `/v1/institutions/${institutionId}`, owner.token)).status).toBe(
      200,
    );
    expect(await available(id)).toBe(true);
    expect((await receiptOf(id)).status).toBe(200);
    expect((await adminReceipt(id)).status).toBe(200);
  });

  it('is stored for a day only and is not opened as a file of its own', async () => {
    const id = await paid();
    succeeded(await receiptOf(id), 200, 'receipt');
    const { rows } = await ownerDb.transaction().execute(async (tx) => {
      await sql`alter table files no force row level security`.execute(tx);
      const found = await sql<{ id: string; kept: boolean }>`
        select id, delete_after = confirmed_at + interval '1 day' as kept
          from files where purpose = ${RECEIPT}
      `.execute(tx);
      await sql`alter table files force row level security`.execute(tx);
      return found;
    });
    expect(rows).toEqual([{ id: expect.any(String), kept: true }]);
    expect((await api('get', `/v1/files/${rows[0]!.id}/download`, owner.token)).status).toBe(404);
  });

  it('is refused for a due not yet paid, hidden from another Society and closed to anyone else', async () => {
    const open = await due();
    expect(answered(await receiptOf(open))).toEqual([409, 'INVALID_STATE']);
    expect(answered(await adminReceipt(open))).toEqual([409, 'INVALID_STATE']);
    expect(await available(open)).toBe(false);
    const id = await paid();
    expect((await receiptOf(id, otherOwner.token)).status).toBe(404);
    expect((await receiptOf(id, admin)).status).toBe(403);
    expect((await api('get', `/v1/platform/dues/${id}/receipt`, owner.token)).status).toBe(403);
    expect((await api('delete', `/v1/platform/dues/${id}/receipt`, owner.token)).status).toBe(403);
  });

  it('can be taken back and issued again, with the same time on it', async () => {
    const id = await paid();
    const issuedAt = (await read(id)).receipt!.issuedAt;

    const taken = await takeBack(id);
    expect(taken.status).toBe(200);
    expect(taken.body.data).toMatchObject({
      dueStatus: 2,
      receipt: { issuedAt, withdrawnAt: expect.any(String) },
    });
    expect((await receiptOf(id)).status).toBe(404);
    expect((await adminReceipt(id)).status).toBe(404);
    expect(await available(id)).toBe(false);
    expect((await takeBack(id)).status).toBe(404);

    const back = await issue(id);
    expect(back.body.data).toMatchObject({ receipt: { issuedAt, withdrawnAt: null } });
    expect((await receiptOf(id)).status).toBe(200);
    expect(await actions(id)).toEqual(
      expect.arrayContaining(['platform_due.withdraw_receipt', 'platform_due.issue_receipt']),
    );
    const [withdrawn] = await readAuditRows<{ new_values: object }>(
      ownerDb,
      sql`entity_id = ${id} and action = 'platform_due.withdraw_receipt'`,
    );
    expect(withdrawn!.new_values).toMatchObject({ receipt_withdrawn_at: expect.any(String) });
  });

  it('corrects how a payment was recorded and keeps the time it was marked paid', async () => {
    const id = await paid();
    const before = await read(id);
    const res = await correct(id, {
      version: before.version,
      paidDate: '2026-05-09',
      paymentMode: 2,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      dueStatus: 2,
      paidDate: '2026-05-09',
      paymentMode: 2,
      paymentReference: null,
      version: before.version + 1,
      receipt: { issuedAt: before.receipt!.issuedAt },
    });
    expect(
      answered(
        await correct(id, { version: before.version, paidDate: '2026-05-09', paymentMode: 2 }),
      ),
    ).toEqual([409, 'VERSION_CONFLICT']);
  });

  it('refuses a corrected payment date after the India day on the receipt', async () => {
    const id = await paid();
    // Marked paid at 01:30 on 13 May in India, which is the evening of the 12th in UTC.
    await ownerDb.transaction().execute(async (tx) => {
      await sql`select set_config('app.role_code', '1', true)`.execute(tx);
      await sql`update platform_dues set paid_marked_at = '2026-05-12T20:00:00Z' where id = ${id}`.execute(
        tx,
      );
    });
    const late = await correct(id, {
      version: (await read(id)).version,
      paidDate: '2026-05-14',
      paymentMode: 3,
    });
    expect(answered(late)).toEqual([400, 'VALIDATION_FAILED']);
    expect(late.body.errors).toEqual([
      expect.objectContaining({ field: 'paidDate', code: 'OUT_OF_RANGE' }),
    ]);
    const onTheDay = await correct(id, {
      version: (await read(id)).version,
      paidDate: '2026-05-13',
      paymentMode: 3,
    });
    expect(onTheDay.status).toBe(200);
  });

  it('undoes a payment, after which the due can be fixed and paid again', async () => {
    const id = await paid();
    const before = await read(id);
    const res = await undo(id, before.version);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      dueStatus: 1,
      paidDate: null,
      paymentMode: null,
      paymentReference: null,
      paymentProof: null,
      receipt: null,
    });
    expect((await receiptOf(id)).status).toBe(409);

    const version = (await read(id)).version;
    const edited = await api('patch', `/v1/platform/dues/${id}`, admin, {
      version,
      studentCount: 12,
    });
    expect(edited.body.data).toMatchObject({ totalAmount: '600.00' });
    succeeded(await pay(id, version + 1), 200, 'paid again');
    expect((await read(id)).receipt).toEqual({ issuedAt: expect.any(String), withdrawnAt: null });
    expect(await actions(id)).toEqual(expect.arrayContaining(['platform_due.undo_payment']));
  });

  it('takes the proof of the payment away when the payment is undone', async () => {
    const id = await due();
    const fileId = await kit.readyFile(admin, institutionId, { purpose: 15 });
    succeeded(
      await api('post', `/v1/platform/dues/${id}/mark-paid`, admin, {
        version: 1,
        paidDate: '2026-05-10',
        paymentMode: 1,
        proofFileId: fileId,
      }),
      200,
      'paid',
    );
    const res = await undo(id, (await read(id)).version);
    expect(res.body.data).toMatchObject({ paymentProof: null });
    expect((await api('get', `/v1/platform/dues/${id}/payment-proof`, admin)).status).toBe(404);
  });

  it('still refuses in the database any other change to a Paid due', async () => {
    const id = await paid();
    const change = (set: string) =>
      ownerDb.transaction().execute(async (tx) => {
        await sql`select set_config('app.role_code', '1', true)`.execute(tx);
        await sql`update platform_dues set ${sql.raw(set)} where id = ${id}`.execute(tx);
      });
    for (const set of [
      "total_amount = '1.00', base_amount = '1.00'",
      "due_status = 0, paid_date = null, payment_mode = null, payment_reference = null, paid_marked_at = null, cancelled_at = now(), cancelled_by = created_by, cancel_reason = 'x'",
      'due_status = 1, paid_date = null, payment_mode = null, payment_reference = null, paid_marked_at = null, student_count = 1',
    ]) {
      await expect(change(set)).rejects.toThrow(/cannot be changed this way/);
    }
    expect((await read(id)).dueStatus).toBe(2);
  });
});
