import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { JobRunner, type ClaimedJob } from '../../src/platform/jobs/index.js';
import { ReceiptPdfProcessor } from '../../src/modules/fees/receipt-pdf.processor.js';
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
const otherParentEmail = randomEmail('other-parent');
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

/** FEE-13 to FEE-15 and the `render_receipt` job (API design 10.21, "As built (Phase 7 B6)"). */
describe('the receipt PDF', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let runner: JobRunner;
  let owner: SignedInPerson;
  let secondAdmin: SignedInPerson;
  let otherOwner: SignedInPerson;
  let teacherToken: string;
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
  const fileOf = async (receiptId: string) =>
    (
      await database.transaction(asOwner(), (tx) =>
        sql<{
          id: string;
          purpose: number;
          storage_bucket: number;
          file_status: number;
          created_by: string | null;
          size_bytes: number;
          original_filename: string | null;
          content_type: string;
          checksum_sha256: Buffer | null;
          delete_after: Date | null;
          object_key: string;
        }>`select f.id, f.purpose, f.storage_bucket, f.file_status, f.created_by, f.size_bytes, f.original_filename,
                  f.content_type, f.checksum_sha256, f.delete_after, f.object_key
             from fee_receipts r join files f on f.id = r.receipt_pdf_file_id where r.id = ${receiptId}`.execute(
          tx,
        ),
      )
    ).rows[0];
  const jobsOf = async (kind: string) =>
    (
      await sql<{ job_status: number; payload: { receiptId: string; cancelled: boolean } }>`
        select job_status, payload from jobs where society_id = ${societyId} and kind = ${kind}
         order by created_at`.execute(ownerDb)
    ).rows;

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
    const second = await kit.institution(owner.token, categoryId);
    secondAdmin = await fixtures.institutionAdmin(societyId, [second]);
    otherOwner = await fixtures.owner(await kit.society(admin));
    const teacher = await kit.staff(owner.token, first, categoryId);
    teacherToken = await kit.actingAs(teacher.person.email, 4, societyId);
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

  describe('the job', () => {
    it('is queued with the payment, and until the worker has drawn the PDF the receipt is preparing (409 FILE_NOT_READY, Retry-After 5)', async () => {
      const made = await pay();
      expect(await jobsOf('fees.render_receipt')).toEqual([
        { job_status: 1, payload: { receiptId: made.id, cancelled: false } },
      ]);
      expect((await receipt(made.id)).body.data).toMatchObject({ isPdfReady: false });
      const early = await download(made.id);
      expect([early.status, early.code, early.retryAfter]).toEqual([409, 'FILE_NOT_READY', '5']);
    });

    it('queues nothing for a payment that is refused', async () => {
      const res = await request(t.app.getHttpServer())
        .post(`/v1/fee-accounts/${account}/payments`)
        .set('Authorization', `Bearer ${owner.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({ amount: '99999.00', paidDate: '2026-05-20', paymentMode: 1 });
      expect(res.status).toBe(422);
      expect(await jobsOf('fees.render_receipt')).toEqual([]);
    });

    it('draws the PDF from the snapshot and stores it as a private, Ready file of purpose 8 that no one uploaded', async () => {
      const made = await pay();
      await drain();
      expect((await jobsOf('fees.render_receipt')).map((job) => job.job_status)).toEqual([3]);
      expect((await receipt(made.id)).body.data).toMatchObject({ isPdfReady: true });
      const file = (await fileOf(made.id))!;
      expect(file).toMatchObject({
        purpose: 8,
        storage_bucket: 1,
        file_status: 2,
        created_by: null,
        content_type: 'application/pdf',
        original_filename: `receipt-${made.receiptNo.replaceAll('/', '-')}.pdf`,
        delete_after: null,
      });
      expect(file.checksum_sha256?.length).toBe(32);
      expect(file.object_key).toMatch(new RegExp(`^${societyId}/${first}/8/`));
      const link = await download(made.id);
      expect(link.status).toBe(200);
      expect(new Date(link.data!.expiresAt).getTime()).toBeGreaterThan(Date.now() - 60_000);
      const pdf = await fetchPdf(link.data!.url);
      expect(pdf.status).toBe(200);
      expect(pdf.headers['content-type']).toBe('application/pdf');
      expect(pdf.headers['content-disposition']).toContain('attachment; filename="receipt-');
      const bytes = Buffer.from(pdf.body as Buffer);
      expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
      expect(bytes.length).toBe(file.size_bytes);
    });

    it('does not draw a receipt twice, and a job that is claimed again finds the file it made', async () => {
      const made = await pay();
      await drain();
      const before = (await fileOf(made.id))!;
      const processor = t.app.get(ReceiptPdfProcessor);
      const job: ClaimedJob = {
        id: randomUUID(),
        kind: 'fees.render_receipt',
        societyId,
        institutionId: first,
        startedBy: owner.person,
        payload: { receiptId: made.id, cancelled: false },
        attempts: 1,
      };
      await processor.run(job, { keep: () => Promise.resolve() });
      expect((await fileOf(made.id))!.id).toBe(before.id);
      // A cancel queued the same job id twice (the worker died after the commit): the second run changes nothing.
      const again = { ...job, payload: { receiptId: made.id, cancelled: true } };
      await processor.run(again, { keep: () => Promise.resolve() });
      const once = (await fileOf(made.id))!;
      await processor.run(again, { keep: () => Promise.resolve() });
      expect((await fileOf(made.id))!.id).toBe(once.id);
      const count = await sql<{ n: number }>`
        select count(*)::int as n from files where society_id = ${societyId} and purpose = 8`.execute(
        ownerDb,
      );
      expect(count.rows[0]!.n).toBe(2);
    });

    it('draws a cancelled receipt again with the stamp, lets the old file go and keeps the PDF downloadable meanwhile', async () => {
      const made = await pay();
      await drain();
      const old = (await fileOf(made.id))!;
      const oldPdf = Buffer.from(
        (await fetchPdf((await download(made.id)).data!.url)).body as Buffer,
      );
      succeeded(
        await api('post', `/v1/fee-receipts/${made.id}/cancel`, owner.token, {
          reason: 'Cheque bounced',
        }),
        200,
        'cancel',
      );
      expect((await jobsOf('fees.render_receipt')).map((job) => job.payload.cancelled)).toEqual([
        false,
        true,
      ]);
      expect((await download(made.id)).status).toBe(200);
      expect((await fileOf(made.id))!.id).toBe(old.id);
      await drain();
      const fresh = (await fileOf(made.id))!;
      expect(fresh.id).not.toBe(old.id);
      expect(fresh.size_bytes).toBeGreaterThan(old.size_bytes);
      const stampedPdf = Buffer.from(
        (await fetchPdf((await download(made.id)).data!.url)).body as Buffer,
      );
      expect(stampedPdf.length).toBeGreaterThan(oldPdf.length);
      const let_go = await sql<{ delete_after: Date | null; file_status: number }>`
        select delete_after, file_status from files where id = ${old.id}`.execute(ownerDb);
      expect(let_go.rows[0]!.delete_after).not.toBeNull();
      expect((await receipt(made.id)).body.data).toMatchObject({
        receiptStatus: 0,
        isPdfReady: true,
      });
    });
  });

  describe('FEE-15 download', () => {
    it('gives an Owner and an Admin of the Institution a five-minute link, and 404 to anyone else', async () => {
      const made = await pay();
      await drain();
      expect((await download(made.id)).status).toBe(200);
      const outsiders = [secondAdmin.token, otherOwner.token];
      for (const token of outsiders) expect((await download(made.id, token)).status).toBe(404);
      expect((await download(made.id, teacherToken)).status).toBe(403);
      expect((await download(randomUUID())).status).toBe(404);
    });

    it('gives the parent of the student the link, and another child’s parent 404', async () => {
      const made = await pay();
      await drain();
      const mine = await download(made.id, parentToken);
      expect(mine.status).toBe(200);
      const pdf = await fetchPdf(mine.data!.url);
      expect(
        Buffer.from(pdf.body as Buffer)
          .subarray(0, 5)
          .toString(),
      ).toBe('%PDF-');
      expect((await download(made.id, otherParentToken)).status).toBe(404);
    });

    it('answers a parent 409 while the PDF is being made, as it does an admin', async () => {
      const made = await pay();
      const early = await download(made.id, parentToken);
      expect([early.status, early.code, early.retryAfter]).toEqual([409, 'FILE_NOT_READY', '5']);
    });

    it('is not open to the file link FIL-03 for a parent, and an Owner may still open it there', async () => {
      const made = await pay();
      await drain();
      const file = (await fileOf(made.id))!;
      expect((await api('get', `/v1/files/${file.id}/download`, parentToken)).status).toBe(404);
      expect((await api('get', `/v1/files/${file.id}/download`, owner.token)).status).toBe(200);
    });

    it('cannot be asked for as an upload (400 INVALID_CODE)', async () => {
      const res = await api('post', '/v1/files/uploads', owner.token, {
        purpose: 8,
        institutionId: first,
        contentType: 'application/pdf',
        sizeBytes: 100,
        fileName: 'receipt.pdf',
      });
      expect(res.status).toBe(400);
      expect(res.body.errors).toMatchObject([{ field: 'purpose', code: 'INVALID_CODE' }]);
    });
  });

  describe('FEE-13 for a parent', () => {
    it('leaves out the note, the proof and the cancel reason, and keeps what the PDF shows', async () => {
      const made = await pay();
      await api('post', `/v1/fee-receipts/${made.id}/cancel`, owner.token, {
        reason: 'Cheque bounced',
      });
      const mine = (await receipt(made.id, parentToken)).body;
      expect(mine.data).toMatchObject({
        id: made.id,
        receiptNo: made.receiptNo,
        amount: '12000.00',
        referenceNo: 'UPI-77',
        receiptStatus: 0,
      });
      for (const hidden of ['note', 'proofFileId', 'cancelReason']) {
        expect(mine.data).not.toHaveProperty(hidden);
      }
      const admin = (await receipt(made.id)).body;
      expect(admin.data).toMatchObject({
        note: 'Paid by the uncle',
        cancelReason: 'Cheque bounced',
      });
    });

    it('is 404 for another child’s parent, and a parent cannot pay or cancel (403)', async () => {
      const made = await pay();
      expect((await receipt(made.id, otherParentToken)).status).toBe(404);
      expect((await receipt(randomUUID(), parentToken)).status).toBe(404);
      expect(
        (await api('post', `/v1/fee-receipts/${made.id}/cancel`, parentToken, { reason: 'No way' }))
          .status,
      ).toBe(403);
    });
  });

  describe('a parent of a student who has left (product decision of 6 Dec 2026)', () => {
    const leave = (reason = 1) =>
      api('delete', `/v1/students/${diya.id}?reason=${String(reason)}`, owner.token);
    const feesTab = (token: string) => api('get', `/v1/students/${diya.id}/fee-account`, token);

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
      expect((await api('get', `/v1/students/${diya.id}`, parentToken)).status).toBe(404);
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

    it('asks an admin the same as before: the Fees tab of a student who left is theirs', async () => {
      succeeded(await leave(), 200, 'leave');
      expect((await feesTab(owner.token)).status).toBe(200);
    });
  });
});
