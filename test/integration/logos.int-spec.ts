import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { readAuditRows } from '../support/audit-rows.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit, succeeded } from '../support/school-kit.js';
import { signInMobile } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const SOCIETY_LOGO = 1;
const INSTITUTION_LOGO = 2;
const ADMIN = 3;
const TEACHER = 4;

/**
 * Logos (DDD 16.2 purposes 1 and 2, API design 15.2): Super Admin uploads a Society's logo from the console and sets
 * it with PLT-48; the Owner or an Admin of an Institution uploads its logo and sets it with INS-11. The public address
 * shows in PLT-04, INS-01, INS-03, PLT-45 and the home greeting, for a parent too.
 */
describe('logos of Societies and Institutions', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let admin: string;
  let owner: SignedInPerson;
  let societyId: string;
  let first: string;
  let second: string;
  let parent: string;
  let teacher: string;
  let childId: string;

  const societyLogo = (societyOf = societyId, token = admin) =>
    kit.readyFile(
      token,
      null,
      { purpose: SOCIETY_LOGO, societyId: societyOf, contentType: 'image/jpeg' },
      true,
    );
  const institutionLogo = (institutionId = first, token = owner.token) =>
    kit.readyFile(
      token,
      institutionId,
      { purpose: INSTITUTION_LOGO, contentType: 'image/jpeg' },
      true,
    );
  const setSocietyLogo = (logoFileId: unknown, token = admin, id = societyId) =>
    api('put', `/v1/platform/societies/${id}/logo`, token, { logoFileId });
  const setInstitutionLogo = (logoFileId: unknown, token = owner.token, id = first) =>
    api('put', `/v1/institutions/${id}/logo`, token, { logoFileId });
  const greetingLogo = async (query: string, token: string) =>
    (
      (await api('get', `/v1/home${query}`, token)).body.data as unknown as {
        greeting: { logoUrl: string | null };
      }
    ).greeting.logoUrl;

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
    const classes = await kit.masters(admin, 'predefined-classes');
    const sections = await kit.masters(admin, 'predefined-sections');
    societyId = await kit.society(admin);
    owner = await fixtures.owner(societyId);
    first = await kit.institution(owner.token, categoryId);
    second = await kit.institution(owner.token, categoryId);
    const year = await kit.year(owner.token, first);
    const classId = await kit.klass(owner.token, first, classes.find((c) => c.code === 'C09')!.id);
    const sectionId = await kit.section(
      owner.token,
      classId,
      sections.find((s) => s.code === 'A')!.id,
    );
    const staff = await kit.staff(owner.token, first, categoryId, { firstName: 'Meera' });
    teacher = await kit.actingAs(staff.person.email, TEACHER, societyId);
    const child = await kit.student(owner.token, first, {
      academicYearId: year,
      classId,
      sectionId,
    });
    childId = child.id;
    parent = (await signInMobile(t, child.guardians[0]!.email!)).accessToken;
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('a Society’s logo (FIL-01 purpose 1, PLT-48)', () => {
    it('is uploaded by Super Admin for the Society named, set, shown in PLT-04 with an address that loads, and audited', async () => {
      const fileId = await societyLogo();
      const set = await setSocietyLogo(fileId);
      expect(set.status).toBe(200);
      const url = set.body.data.logoUrl as string;
      expect(set.body.data).toMatchObject({
        logoFileId: fileId,
        logoUrl: expect.stringContaining('/public/'),
      });
      expect(url).toContain(`/${societyId}/_society/1/`);
      const detail = (await api('get', `/v1/platform/societies/${societyId}`, admin)).body.data;
      expect(detail).toMatchObject({ logoFileId: fileId, logoUrl: url });
      // PLT-02 rows carry the logo too.
      const listed = (
        await api(
          'get',
          `/v1/platform/societies?q=${encodeURIComponent(detail.code as string)}`,
          admin,
        )
      ).body.data as unknown as { id: string; logoUrl: string | null }[];
      expect(listed.find((line) => line.id === societyId)?.logoUrl).toBe(url);
      const image = await request(t.app.getHttpServer()).get(new URL(url).pathname);
      expect(image.status).toBe(200);
      expect(image.headers['content-type']).toBe('image/jpeg');

      const rows = await readAuditRows<{ action: string; new_values: unknown }>(
        ownerDb,
        sql`entity_id = ${societyId} and action = 'society.update'`,
      );
      expect(rows.map((row) => row.new_values)).toContainEqual({ logo_file_id: fileId });
    });

    it('is taken off with null, and the same logo again writes nothing', async () => {
      const fileId = await societyLogo();
      const version = succeeded(await setSocietyLogo(fileId), 200, 'set').body.data.version;
      expect((await setSocietyLogo(fileId)).body.data.version).toBe(version);
      const cleared = await setSocietyLogo(null);
      expect(cleared.body.data).toMatchObject({ logoFileId: null, logoUrl: null });
    });

    it('takes only a Society logo of this Society', async () => {
      const other = await kit.society(admin);
      const foreign = await societyLogo(other);
      expect((await setSocietyLogo(foreign)).status).toBe(400);
      expect((await setSocietyLogo(await institutionLogo())).status).toBe(400);
      expect((await setSocietyLogo('not-a-uuid')).status).toBe(400);
      expect((await api('put', `/v1/platform/societies/${societyId}/logo`, admin, {})).status).toBe(
        400,
      );
    });

    it('is refused to an Owner, both the upload and the setting, and is 404 for an unknown Society', async () => {
      const asked = await api('post', '/v1/files/uploads', owner.token, {
        purpose: SOCIETY_LOGO,
        societyId,
        contentType: 'image/jpeg',
        sizeBytes: 64,
        fileName: 'logo.jpg',
      });
      expect(asked.status).toBe(403);
      expect((await setSocietyLogo(null, owner.token)).status).toBe(403);
      const unknown = await api('post', '/v1/files/uploads', admin, {
        purpose: SOCIETY_LOGO,
        societyId: '0195f0c2-7a1b-7c3d-8e4f-0123456789ab',
        contentType: 'image/jpeg',
        sizeBytes: 64,
        fileName: 'logo.jpg',
      });
      expect(unknown.status).toBe(404);
    });
  });

  describe('an Institution’s logo (FIL-01 purpose 2, INS-11)', () => {
    it('is set by the Owner and shown in INS-01, INS-03 and PLT-45, for the Institution that has one', async () => {
      const fileId = await institutionLogo();
      const set = await setInstitutionLogo(fileId);
      expect(set.status).toBe(200);
      const url = set.body.data.logoUrl as string;
      expect(url).toContain(`/${societyId}/${first}/2/`);
      const options = (await api('get', '/v1/institutions', owner.token)).body.data as unknown as {
        id: string;
        logoUrl: string | null;
      }[];
      expect(options.find((o) => o.id === first)?.logoUrl).toBe(url);
      expect(options.find((o) => o.id === second)?.logoUrl).toBeNull();
      expect((await api('get', `/v1/institutions/${first}`, teacher)).body.data).toMatchObject({
        logoFileId: fileId,
        logoUrl: url,
      });
      expect(
        (await api('get', `/v1/platform/institutions/${first}`, admin)).body.data.logoUrl,
      ).toBe(url);
    });

    it('is set by an Admin of the Institution, and refused to a teacher', async () => {
      const staff = await kit.staff(
        owner.token,
        first,
        (await kit.masters(admin, 'class-categories'))[0]!.id,
        {
          firstName: 'Ira',
        },
      );
      succeeded(
        await api('post', `/v1/institutions/${first}/admins`, owner.token, {
          staffMemberId: staff.id,
        }),
        201,
        'admin grant',
      );
      const institutionAdmin = await kit.actingAs(staff.person.email, ADMIN, societyId);
      const fileId = await institutionLogo(first, institutionAdmin);
      expect((await setInstitutionLogo(fileId, institutionAdmin)).status).toBe(200);
      expect((await setInstitutionLogo(null, teacher)).status).toBe(403);
      const asked = await api('post', '/v1/files/uploads', teacher, {
        purpose: INSTITUTION_LOGO,
        institutionId: first,
        contentType: 'image/jpeg',
        sizeBytes: 64,
        fileName: 'logo.jpg',
      });
      expect(asked.status).toBe(403);
    });

    it('takes only a logo of this Institution', async () => {
      expect((await setInstitutionLogo(await institutionLogo(second))).status).toBe(400);
      expect((await setInstitutionLogo(await societyLogo())).status).toBe(400);
    });
  });

  describe('the school logo in the home greeting (HOME-01)', () => {
    it('is the Society’s while the Institution has none, then the Institution’s, for the Owner and a parent', async () => {
      expect(await greetingLogo(`?institutionId=${first}`, owner.token)).toBeNull();
      expect(await greetingLogo(`?studentId=${childId}`, parent)).toBeNull();

      const society = succeeded(await setSocietyLogo(await societyLogo()), 200, 'society logo').body
        .data.logoUrl;
      expect(await greetingLogo(`?institutionId=${first}`, owner.token)).toBe(society);
      expect(await greetingLogo(`?studentId=${childId}`, parent)).toBe(society);

      const own = succeeded(await setInstitutionLogo(await institutionLogo()), 200, 'logo').body
        .data.logoUrl;
      expect(await greetingLogo(`?institutionId=${first}`, owner.token)).toBe(own);
      expect(await greetingLogo(`?studentId=${childId}`, parent)).toBe(own);
      expect(await greetingLogo(`?institutionId=${second}`, owner.token)).toBe(society);
    });
  });

  describe('the sweep (DDD 16.4)', () => {
    it('gives up a replaced or never-used logo once its grace is over, and keeps the logos in use', async () => {
      const replaced = await institutionLogo();
      succeeded(await setInstitutionLogo(replaced), 200, 'first logo');
      const current = await institutionLogo();
      succeeded(await setInstitutionLogo(current), 200, 'second logo');
      const unused = await societyLogo();
      const used = await societyLogo();
      succeeded(await setSocietyLogo(used), 200, 'society logo');

      await sql`select maintenance.expire_files(30, 0)`.execute(ownerDb);
      const { rows } = await sql<{ id: string; due: boolean }>`
        select id, delete_after is not null as due from files
         where id in (${replaced}, ${current}, ${unused}, ${used})
      `.execute(ownerDb);
      const due = Object.fromEntries(rows.map((row) => [row.id, row.due]));
      expect(due).toEqual({ [replaced]: true, [current]: false, [unused]: true, [used]: false });
    });
  });
});
