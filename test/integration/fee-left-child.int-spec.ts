import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { JobRunner } from '../../src/platform/jobs/index.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import {
  SchoolKit,
  succeeded,
  type SchoolStudent,
  type StudentPlace,
} from '../support/school-kit.js';
import { signInMobile } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');

const randomEmail = (host: string) => `${Math.random().toString(36).slice(2)}@${host}.test`;
const parentEmail = randomEmail('parent');
const otherParentEmail = randomEmail('parent');
const guardianOf = (email: string) => ({
  firstName: 'Ravi',
  relation: 1,
  phone: { countryCode: '91', number: '9845012345' },
  email,
  isPrimary: true,
  isEmergencyContact: true,
});

interface Receipt {
  id: string;
  receiptNo: string;
  note?: string | null;
  proofFileId?: string | null;
  cancelReason?: string | null;
  receiptStatus: number;
  isPdfReady: boolean;
}

/** The parent's read of the fees of a student who has left and still owes (API design "As built (Phase 7 B6b)"). */
describe('a parent of a student who has left', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let runner: JobRunner;
  let owner: SignedInPerson;
  let parentToken: string;
  let otherParentToken: string;
  let societyId: string;
  let first: string;
  let diya: SchoolStudent;
  let account: string;

  const asOwner = () => ({
    societyId,
    institutionIds: [first],
    roleCode: 2,
    personId: owner.person,
  });
  const drain = async () => {
    while (await runner.runNext()) {
      // the worker draws what the payments queued
    }
  };
  const pay = async (fields: object = {}) => {
    const res = await request(t.app.getHttpServer())
      .post(`/v1/fee-accounts/${account}/payments`)
      .set('Authorization', `Bearer ${owner.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        amount: '12000.00',
        paidDate: '2026-05-20',
        paymentMode: 3,
        referenceNo: 'UPI-77',
        note: 'Paid by the uncle',
        ...fields,
      });
    succeeded(res as never, 201, 'payment');
    return (res.body as { data: { receipt: Receipt } }).data.receipt;
  };
  const leave = (reason = 1) =>
    api('delete', `/v1/students/${diya.id}?reason=${String(reason)}`, owner.token);
  const feesTab = (token: string) => api('get', `/v1/students/${diya.id}/fee-account`, token);
  const receipt = (id: string, token = owner.token) => api('get', `/v1/fee-receipts/${id}`, token);
  const download = async (id: string, token = owner.token) => {
    const res = await request(t.app.getHttpServer())
      .get(`/v1/fee-receipts/${id}/download`)
      .set('Authorization', `Bearer ${token}`);
    return {
      status: res.status,
      code: (res.body as { code?: string }).code,
      data: (res.body as { data?: { url: string; expiresAt: string } }).data,
      retryAfter: res.headers['retry-after'] as string | undefined,
    };
  };
  const fetchPdf = async (url: string) =>
    request(t.app.getHttpServer()).get(new URL(url).pathname).buffer();
  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    t = await createTestApp({ imports: [FixtureModule] });
    database = t.app.get(DatabaseService);
    fixtures = new PlatformFixtures(t, ownerDb);
    api = apiCaller(t);
    kit = new SchoolKit(t, api);
    runner = t.app.get(JobRunner);
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    await clearLoginState(ownerDb);
    const admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    const classes = await kit.masters(admin, 'predefined-classes');
    const sectionCodes = await kit.masters(admin, 'predefined-sections');
    societyId = await kit.society(admin);
    owner = await fixtures.owner(societyId);
    first = await kit.institution(owner.token, categoryId);
    const year = await kit.year(owner.token, first, {
      startDate: '2026-04-01',
      endDate: '2027-03-31',
    });
    const classId = await kit.klass(owner.token, first, classes.find((c) => c.code === 'C09')!.id);
    const sectionA = await kit.section(
      owner.token,
      classId,
      sectionCodes.find((s) => s.code === 'A')!.id,
    );
    const place: StudentPlace = { academicYearId: year, classId, sectionId: sectionA };
    diya = await kit.student(owner.token, first, place, {
      firstName: 'Diya',
      guardians: [guardianOf(parentEmail)],
      enrolment: { ...place, rollNumber: '1' },
    });
    await kit.student(owner.token, first, place, {
      firstName: 'Eshan',
      guardians: [guardianOf(otherParentEmail)],
      enrolment: { ...place, rollNumber: '2' },
    });
    succeeded(
      await api('post', '/v1/fee-structures', owner.token, {
        institutionId: first,
        academicYearId: year,
        classId,
        applyTo: 1,
        categories: [{ categoryName: 'Tuition', amount: '30000.00', displayOrder: 0 }],
        instalments: [
          { instalmentNo: 1, dueDate: '2026-05-10' },
          { instalmentNo: 2, dueDate: '2026-12-15' },
        ],
      }),
      201,
      'fee structure',
    );
    account = (
      await database.transaction(asOwner(), (tx) =>
        sql<{ id: string }>`select a.id from student_fee_accounts a
          join student_enrolments e on e.id = a.student_enrolment_id
         where e.student_id = ${diya.id}`.execute(tx),
      )
    ).rows[0]!.id;
    parentToken = (await signInMobile(t, parentEmail)).accessToken;
    otherParentToken = (await signInMobile(t, otherParentEmail)).accessToken;
  });

  afterEach(async () => {
    await drain();
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('a parent of a student who has left (product decision of 6 Dec 2026)', () => {
    it('still reads the Fees tab, the receipt and its PDF while a balance is owed, and nothing else about the child', async () => {
      const made = await pay();
      await drain();
      succeeded(await leave(), 200, 'leave');
      const tab = await feesTab(parentToken);
      expect(tab.status).toBe(200);
      expect(tab.body.data).toMatchObject({
        summary: {
          totalPayableAmount: '30000.00',
          paidAmount: '12000.00',
          balanceAmount: '18000.00',
        },
        receipts: [{ id: made.id }],
      });
      expect((await receipt(made.id, parentToken)).status).toBe(200);
      const link = await download(made.id, parentToken);
      expect(link.status).toBe(200);
      expect(
        Buffer.from((await fetchPdf(link.data!.url)).body as Buffer)
          .subarray(0, 5)
          .toString(),
      ).toBe('%PDF-');
      // The profile is no parent endpoint; the attendance calendar is, and it stays shut for a child who has left.
      expect((await api('get', `/v1/students/${diya.id}`, parentToken)).status).toBe(403);
      expect(
        (await api('get', `/v1/students/${diya.id}/attendance?month=2026-05`, parentToken)).status,
      ).toBe(404);
      const paying = await request(t.app.getHttpServer())
        .post(`/v1/fee-accounts/${account}/payments`)
        .set('Authorization', `Bearer ${parentToken}`)
        .set('Idempotency-Key', randomUUID())
        .send({ amount: '1000.00', paidDate: '2026-05-20', paymentMode: 1 });
      expect(paying.status).toBe(403);
      expect(
        (await api('post', `/v1/fee-receipts/${made.id}/cancel`, parentToken, { reason: 'No way' }))
          .status,
      ).toBe(403);
    });

    it('lists the child as fees only when the parent signs in, so a parent whose only child has left still gets in', async () => {
      await pay();
      succeeded(await leave(), 200, 'leave');
      const login = await signInMobile(t, parentEmail);
      const parent = login.contexts.find((context) => context.roleCode === 5)!;
      expect(parent.children).toMatchObject([
        { studentId: diya.id, feesOnly: true, className: null },
      ]);
      expect(parent.isBlocked).toBe(false);
    });

    it('is another child’s parent 404, as before', async () => {
      await pay();
      succeeded(await leave(), 200, 'leave');
      expect((await feesTab(otherParentToken)).status).toBe(404);
    });

    it('stops once nothing is owed: the Fees tab and the receipts are 404 again', async () => {
      const made = await pay();
      await drain();
      succeeded(await leave(), 200, 'leave');
      expect((await feesTab(parentToken)).status).toBe(200);
      await pay({ amount: '18000.00' });
      expect((await feesTab(parentToken)).status).toBe(404);
      expect((await receipt(made.id, parentToken)).status).toBe(404);
      expect((await download(made.id, parentToken)).status).toBe(404);
    });

    it('does not open for a student made by mistake, which cancels the account', async () => {
      succeeded(await leave(2), 200, 'leave');
      expect((await feesTab(parentToken)).status).toBe(404);
    });

    it('does not open once the account is closed, though a balance is still on it', async () => {
      const made = await pay();
      await drain();
      succeeded(await leave(), 200, 'leave');
      expect((await feesTab(parentToken)).status).toBe(200);
      await database.transaction(asOwner(), (tx) =>
        sql`update student_fee_accounts set account_status = 0 where id = ${account}`.execute(tx),
      );
      expect((await feesTab(parentToken)).status).toBe(404);
      expect((await receipt(made.id, parentToken)).status).toBe(404);
      expect((await download(made.id, parentToken)).status).toBe(404);
      const parent = (await signInMobile(t, parentEmail)).contexts.find((c) => c.roleCode === 5);
      expect(parent?.children ?? []).toEqual([]);
    });

    it('does not open for a guardian whose link was ended: the child is theirs no more', async () => {
      const made = await pay();
      await drain();
      succeeded(await leave(), 200, 'leave');
      expect((await feesTab(parentToken)).status).toBe(200);
      await database.transaction(asOwner(), (tx) =>
        sql`update student_guardians set status = 0 where student_id = ${diya.id}`.execute(tx),
      );
      expect((await feesTab(parentToken)).status).toBe(404);
      expect((await receipt(made.id, parentToken)).status).toBe(404);
      expect((await download(made.id, parentToken)).status).toBe(404);
      const parent = (await signInMobile(t, parentEmail)).contexts.find((c) => c.roleCode === 5);
      expect(parent?.children ?? []).toEqual([]);
    });

    it('asks an admin the same as before: the Fees tab of a student who left is theirs', async () => {
      succeeded(await leave(), 200, 'leave');
      expect((await feesTab(owner.token)).status).toBe(200);
    });
  });
});
