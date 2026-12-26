import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql, type RawBuilder } from 'kysely';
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
import { png } from '../support/images.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit, succeeded } from '../support/school-kit.js';
import { signInMobile } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const INSTITUTION_LOGO = 2;

interface Settings {
  version: number;
  showLogo: boolean;
  showAddress: boolean;
  address: string | null;
  showPhone: boolean;
  phone: string | null;
  profile: {
    address: string | null;
    phone: string | null;
    logoUrl: string | null;
    logoPrintable: boolean;
  };
}

const everything = {
  showLogo: true,
  showAddress: true,
  address: null,
  showPhone: true,
  phone: null,
};

/** FEE-16 to FEE-18 and the head a receipt freezes (API design 10.21a). */
describe('what a school adds to its fee receipts', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let runner: JobRunner;
  let database: DatabaseService;
  let owner: SignedInPerson;
  let firstAdmin: SignedInPerson;
  let secondAdmin: SignedInPerson;
  let otherOwner: SignedInPerson;
  let teacher: string;
  let parent: string;
  let societyId: string;
  let first: string;
  let account: string;

  const path = (institutionId = first) => `/v1/institutions/${institutionId}/fee-receipt`;
  const read = async (token = owner.token) =>
    succeeded(await api('get', path(), token), 200, 'read').body.data as unknown as Settings;
  const save = (body: object, token = owner.token) => api('put', path(), token, body);
  const preview = (body: object, token = owner.token) =>
    request(t.app.getHttpServer())
      .post(`${path()}/preview`)
      .set('Authorization', `Bearer ${token}`)
      .buffer()
      .send(body);
  /** A query as the Owner: the tables are read and changed under the same row-level security the app is held to. */
  const asOwner = <T>(query: RawBuilder<T>) =>
    database.transaction(
      { societyId, institutionIds: [first], roleCode: 2, personId: owner.person },
      async (tx) => (await query.execute(tx)).rows,
    );
  const drain = async () => {
    while (await runner.runNext()) {
      // the worker draws what the payments queued
    }
  };
  const pay = async () => {
    const res = await request(t.app.getHttpServer())
      .post(`/v1/fee-accounts/${account}/payments`)
      .set('Authorization', `Bearer ${owner.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ amount: '1000.00', paidDate: '2026-05-20', paymentMode: 1 });
    succeeded(res as never, 201, 'payment');
    return (res.body as { data: { receipt: { id: string } } }).data.receipt.id;
  };
  const stored = async (receiptId: string) =>
    (
      await asOwner(
        sql<{
          logo_file_id: string | null;
          institution: { name: string; address?: string; phone?: string };
          pdf: string;
        }>`
        select r.logo_file_id, r.receipt_snapshot -> 'institution' as institution, f.object_key as pdf
          from fee_receipts r left join files f on f.id = r.receipt_pdf_file_id
         where r.id = ${receiptId}`,
      )
    )[0]!;
  const logo = (content = png(), contentType = 'image/png') =>
    kit.readyFile(owner.token, first, { purpose: INSTITUTION_LOGO, contentType }, false, content);
  const setLogo = async (logoFileId: string) =>
    succeeded(
      await api('put', `/v1/institutions/${first}/logo`, owner.token, { logoFileId }),
      200,
      'logo',
    );
  const downloadPdf = async (receiptId: string) => {
    const link = succeeded(
      await api('get', `/v1/fee-receipts/${receiptId}/download`, owner.token),
      200,
      'download',
    ).body.data as unknown as { url: string };
    const res = await request(t.app.getHttpServer()).get(new URL(link.url).pathname).buffer();
    return Buffer.from(res.body as Buffer).toString('latin1');
  };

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
    runner = t.app.get(JobRunner);
    database = t.app.get(DatabaseService);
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
    const sections = await kit.masters(admin, 'predefined-sections');
    societyId = await kit.society(admin);
    owner = await fixtures.owner(societyId);
    first = await kit.institution(owner.token, categoryId);
    const second = await kit.institution(owner.token, categoryId);
    firstAdmin = await fixtures.institutionAdmin(societyId, [first]);
    secondAdmin = await fixtures.institutionAdmin(societyId, [second]);
    otherOwner = await fixtures.owner(await kit.society(admin));
    const staff = await kit.staff(owner.token, first, categoryId);
    teacher = await kit.actingAs(staff.person.email, 4, societyId);
    const year = await kit.year(owner.token, first, {
      startDate: '2026-04-01',
      endDate: '2027-03-31',
    });
    const classId = await kit.klass(owner.token, first, classes.find((c) => c.code === 'C09')!.id);
    const sectionId = await kit.section(
      owner.token,
      classId,
      sections.find((s) => s.code === 'A')!.id,
    );
    const child = await kit.student(owner.token, first, {
      academicYearId: year,
      classId,
      sectionId,
    });
    parent = (await signInMobile(t, child.guardians[0]!.email!)).accessToken;
    succeeded(
      await api('post', '/v1/fee-structures', owner.token, {
        institutionId: first,
        academicYearId: year,
        classId,
        applyTo: 1,
        categories: [{ categoryName: 'Tuition', amount: '30000.00', displayOrder: 0 }],
        instalments: [{ instalmentNo: 1, dueDate: '2026-05-10' }],
      }),
      201,
      'fee structure',
    );
    account = (
      await asOwner(
        sql<{ id: string }>`
        select a.id from student_fee_accounts a
          join student_enrolments e on e.id = a.student_enrolment_id
         where e.student_id = ${child.id}`,
      )
    )[0]!.id;
    const profile = (await api('get', `/v1/institutions/${first}`, owner.token)).body.data as {
      version: number;
    };
    succeeded(
      await api('patch', `/v1/institutions/${first}`, owner.token, {
        version: profile.version,
        address: { line1: '12 Lake Road', pincode: '560041' },
        phone: { countryCode: '91', number: '9000000000' },
      }),
      200,
      'profile',
    );
  });

  afterEach(async () => {
    await drain();
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  it('shows nothing chosen until the school saves, with the address and number of its profile', async () => {
    expect(await read()).toEqual({
      version: 0,
      showLogo: false,
      showAddress: false,
      address: null,
      showPhone: false,
      phone: null,
      profile: {
        address: '12 Lake Road, 560041',
        phone: '+91 90000 00000',
        logoUrl: null,
        logoPrintable: false,
      },
    });
  });

  it('saves and changes the choice by version, and audits each change', async () => {
    const saved = succeeded(await save({ version: 0, ...everything }), 200, 'save').body
      .data as unknown as Settings;
    expect(saved).toMatchObject({ version: 1, ...everything });
    succeeded(await save({ version: 1, ...everything }), 200, 'same again');
    expect((await read()).version).toBe(1);
    expect((await save({ version: 0, ...everything })).body.code).toBe('VERSION_CONFLICT');
    const changed = succeeded(
      await save({ version: 1, ...everything, address: 'Opposite the lake' }, firstAdmin.token),
      200,
      'change',
    ).body.data as unknown as Settings;
    expect(changed).toMatchObject({ version: 2, address: 'Opposite the lake' });
    const audits = await asOwner(
      sql<{ n: number }>`
        select count(*)::int as n from audit_logs
         where society_id = ${societyId} and action = 'fee_receipt_settings.update'`,
    );
    expect(audits[0]!.n).toBe(2);
  });

  it('is for the Owner and the Admins of the Institution alone', async () => {
    for (const token of [secondAdmin.token, otherOwner.token]) {
      expect((await api('get', path(), token)).status).toBe(404);
      expect((await save({ version: 0, ...everything }, token)).status).toBe(404);
      expect((await preview(everything, token)).status).toBe(404);
    }
    for (const token of [teacher, parent]) {
      expect((await api('get', path(), token)).status).toBe(403);
      expect((await save({ version: 0, ...everything }, token)).status).toBe(403);
      expect((await preview(everything, token)).status).toBe(403);
    }
  });

  it('refuses what cannot be printed (400)', async () => {
    const res = await save({ version: 0, ...everything, phone: 'call the office' });
    expect(res.status).toBe(400);
    expect(res.body.errors).toMatchObject([{ field: 'phone', code: 'INVALID_FORMAT' }]);
  });

  it('previews a receipt as a PDF with the logo, without saving anything', async () => {
    await setLogo(await logo());
    expect((await read()).profile).toMatchObject({
      logoUrl: expect.stringContaining('/public/') as string,
      logoPrintable: true,
    });
    const res = await preview(everything);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toContain('inline');
    expect(res.headers['cache-control']).toBe('no-store');
    const pdf = Buffer.from(res.body as Buffer).toString('latin1');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(pdf).toContain('/Subtype /Image');
    expect((await read()).version).toBe(0);
  });

  it('puts the chosen head on the receipts made from then on, and leaves earlier ones alone', async () => {
    const logoFileId = await logo();
    await setLogo(logoFileId);
    const before = await pay();
    succeeded(await save({ version: 0, ...everything, phone: '080 0000 0000' }), 200, 'save');
    const after = await pay();
    await drain();

    expect(await stored(before)).toMatchObject({
      logo_file_id: null,
      institution: { name: 'Green Valley School' },
    });
    expect((await stored(before)).institution).not.toHaveProperty('address');
    expect(await stored(after)).toMatchObject({
      logo_file_id: logoFileId,
      institution: { address: '12 Lake Road, 560041', phone: '080 0000 0000' },
    });
    expect(await downloadPdf(after)).toContain('/Subtype /Image');
    expect(await downloadPdf(before)).not.toContain('/Subtype /Image');
  });

  it('keeps the logo a receipt prints when the school replaces it, and never changes it', async () => {
    const printed = await logo();
    await setLogo(printed);
    succeeded(await save({ version: 0, ...everything }), 200, 'save');
    const receiptId = await pay();
    const unprinted = await logo();
    await setLogo(unprinted);
    await setLogo(await logo());

    await sql`select maintenance.expire_files(30, 0)`.execute(ownerDb);
    const { rows } = await sql<{ id: string; due: boolean }>`
      select id, delete_after is not null as due from files
       where id in (${printed}, ${unprinted})`.execute(ownerDb);
    expect(Object.fromEntries(rows.map((row) => [row.id, row.due]))).toEqual({
      [printed]: false,
      [unprinted]: true,
    });
    await expect(
      asOwner(sql`update fee_receipts set logo_file_id = null where id = ${receiptId}`),
    ).rejects.toThrow('A fee receipt is never edited');
  });

  it('makes a receipt without the logo when the school’s picture cannot be drawn', async () => {
    await setLogo(await logo(Buffer.from('RIFF0000WEBPVP8 and then some'), 'image/webp'));
    expect((await read()).profile.logoPrintable).toBe(false);
    succeeded(await save({ version: 0, ...everything }), 200, 'save');
    const receiptId = await pay();
    await drain();
    expect(await downloadPdf(receiptId)).not.toContain('/Subtype /Image');
  });
});
