import { Kysely, PostgresDialect, sql } from 'kysely';
import { newId } from '../../src/common/ids/ids.js';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { ImageFetcher } from '../../src/platform/files/image-fetcher.js';
import { UrlFetchFailed, UrlNotAllowed } from '../../src/platform/files/url-fence.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { readAuditRows } from '../support/audit-rows.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit } from '../support/school-kit.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const missing = '00000000-0000-7000-8000-00000000ffff';

interface Banner {
  id: string;
  title: string;
  image: { id: string; url: string } | null;
  sourceImageUrl: string | null;
  linkUrl: string | null;
  startDate: string;
  endDate: string;
  audience: number;
  displayOrder: number;
  scope: number;
  institutionId: string | null;
  isLive: boolean;
  canEdit: boolean;
  status: number;
  version: number;
}

const fieldsOf = (res: { body: { errors?: { field: string; code: string }[] } }) =>
  Object.fromEntries((res.body.errors ?? []).map((e) => [e.field, e.code]));

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);

/**
 * ADS-01 to ADS-04 and FIL-04 (API design 9.10, 18.4, PRD 7.14): a school's own banners, who makes and changes which, and
 * the picture copied from a link under the fence.
 */
describe('ad banners (PRD 7.14, API design 9.10)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let admin: string;
  let fetcher: ImageFetcher;

  let societyA: string;
  let first: string;
  let second: string;
  let owner: SignedInPerson;
  let firstAdmin: SignedInPerson;
  let secondAdmin: SignedInPerson;
  let otherOwner: SignedInPerson;
  let teacherToken: string;

  /** A Ready banner picture of an Institution, uploaded by the token's person. */
  const picture = (token: string, institutionId = first) =>
    kit.readyFile(
      token,
      institutionId,
      { purpose: 11, contentType: 'image/jpeg', fileName: 'banner.jpg' },
      true,
    );

  const body = async (token: string, fields: object = {}, institutionId = first) => ({
    scope: 2,
    institutionId,
    title: 'Admissions open',
    imageFileId: 'imageFileId' in fields ? undefined : await picture(token, institutionId),
    startDate: '2026-12-01',
    endDate: '2027-01-31',
    ...fields,
  });
  const add = async (token: string, fields: object = {}, institutionId = first) =>
    api('post', '/v1/ad-banners', token, await body(token, fields, institutionId));
  const added = async (fields: object = {}, token = owner.token, institutionId = first) => {
    const res = await add(token, fields, institutionId);
    expect(res.status).toBe(201);
    return res.body.data as unknown as Banner;
  };
  const list = async (query = '', token = owner.token) => {
    const res = await api('get', `/v1/ad-banners${query}`, token);
    expect(res.status).toBe(200);
    return res.body.data as unknown as Banner[];
  };
  const asRole = (roleCode: number, institutionIds: string[], personId?: string) => ({
    societyId: societyA,
    institutionIds,
    roleCode,
    ...(personId ? { personId } : {}),
  });
  const importFrom = (token: string, url: string, institutionId = first) =>
    api('post', '/v1/files/import-from-url', token, { institutionId, url });

  const insertBanner = (
    tenant: ReturnType<typeof asRole>,
    institutionId: string | null,
    file: string,
  ) =>
    database.transaction(tenant, (tx) =>
      sql`insert into ad_banners (society_id, scope, institution_id, title, image_file_id, start_date, end_date)
        values (${societyA}, ${institutionId === null ? 1 : 2}, ${institutionId}, 'x', ${file}, '2026-12-01', '2026-12-02')`.execute(
        tx,
      ),
    );

  const edit = (id: string, fields: object, token = owner.token) =>
    api('patch', `/v1/ad-banners/${id}`, token, fields);
  const audit = (entityId: string) =>
    readAuditRows<{ action: string; institution_id: string | null }>(
      ownerDb,
      sql`entity_id = ${entityId}`,
    );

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
    fetcher = t.app.get(ImageFetcher);
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    t.clock.set('2026-12-05T06:00:00.000Z');
    await clearLoginState(ownerDb);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    societyA = await kit.society(admin);
    owner = await fixtures.owner(societyA);
    first = await kit.institution(owner.token, categoryId);
    second = await kit.institution(owner.token, categoryId);
    firstAdmin = await fixtures.institutionAdmin(societyA, [first]);
    secondAdmin = await fixtures.institutionAdmin(societyA, [second]);
    otherOwner = await fixtures.owner(await kit.society(admin));
    const teacher = await kit.staff(owner.token, first, categoryId);
    teacherToken = await kit.actingAs(teacher.person.email, 4, societyA);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('ADS-02 add', () => {
    it('lets the Owner add a Society banner and an Institution banner, and the Admin only theirs', async () => {
      const society = await added({
        scope: 1,
        institutionId: undefined,
        linkUrl: 'https://school.example/admissions',
        sourceImageUrl: 'https://cdn.example/banner.jpg',
        audience: 2,
        displayOrder: 3,
      });
      expect(society).toMatchObject({
        scope: 1,
        institutionId: null,
        linkUrl: 'https://school.example/admissions',
        sourceImageUrl: 'https://cdn.example/banner.jpg',
        audience: 2,
        displayOrder: 3,
        canEdit: true,
        status: 1,
        version: 1,
        isLive: true,
      });
      expect(society.image).toEqual({
        id: expect.any(String),
        url: expect.stringContaining('/public/'),
      });
      const mine = await added({ title: 'Mine' }, firstAdmin.token);
      expect(mine).toMatchObject({
        scope: 2,
        institutionId: first,
        audience: 1,
        displayOrder: 0,
        linkUrl: null,
        sourceImageUrl: null,
        canEdit: true,
      });
      expect(await added({ title: 'Second' }, owner.token, second)).toMatchObject({
        institutionId: second,
      });
    });

    it('refuses an Admin a Society banner (403 SCOPE_NOT_ALLOWED), an Institution that is not theirs (404), and teachers, parents and the Super Admin (403)', async () => {
      const file = await picture(owner.token);
      const society = await add(firstAdmin.token, { scope: 1, institutionId: undefined });
      expect(society.status).toBe(403);
      expect(society.body.code).toBe('SCOPE_NOT_ALLOWED');
      expect((await add(firstAdmin.token, { imageFileId: file }, second)).status).toBe(404);
      expect((await add(owner.token, { institutionId: missing })).status).toBe(404);
      expect((await add(otherOwner.token, { imageFileId: file })).status).toBe(404);
      const plain = {
        scope: 2,
        institutionId: first,
        title: 'x',
        imageFileId: file,
        startDate: '2026-12-01',
        endDate: '2026-12-02',
      };
      expect((await api('post', '/v1/ad-banners', teacherToken, plain)).status).toBe(403);
      expect((await api('post', '/v1/ad-banners', admin, plain)).status).toBe(403);
      expect(await list()).toEqual([]);
    });

    it('refuses what is not a banner (400)', async () => {
      const file = await picture(owner.token);
      const good = {
        scope: 2,
        institutionId: first,
        title: 'x',
        imageFileId: file,
        startDate: '2026-12-01',
        endDate: '2026-12-02',
      };
      const cases: [object, Record<string, string>][] = [
        [{ ...good, scope: undefined }, { scope: 'REQUIRED' }],
        [{ ...good, scope: 3 }, { scope: 'INVALID_CODE' }],
        [{ ...good, institutionId: undefined }, { institutionId: 'REQUIRED' }],
        [{ ...good, scope: 1 }, { institutionId: 'FIELD_NOT_ALLOWED' }],
        [{ ...good, title: '  ' }, { title: 'REQUIRED' }],
        [{ ...good, title: 'x'.repeat(101) }, { title: 'TOO_LONG' }],
        [{ ...good, imageFileId: undefined }, { imageFileId: 'REQUIRED' }],
        [{ ...good, imageFileId: 'nope' }, { imageFileId: 'INVALID_FORMAT' }],
        [{ ...good, startDate: undefined }, { startDate: 'REQUIRED' }],
        [{ ...good, startDate: '2026-02-30' }, { startDate: 'INVALID_FORMAT' }],
        [{ ...good, endDate: '2026-11-30' }, { endDate: 'OUT_OF_RANGE' }],
        [{ ...good, linkUrl: 'http://school.example' }, { linkUrl: 'INVALID_FORMAT' }],
        [{ ...good, linkUrl: 'javascript:alert(1)' }, { linkUrl: 'INVALID_FORMAT' }],
        [
          { ...good, sourceImageUrl: 'ftp://x.example/a.jpg' },
          { sourceImageUrl: 'INVALID_FORMAT' },
        ],
        [{ ...good, linkUrl: `https://x.example/${'a'.repeat(2048)}` }, { linkUrl: 'TOO_LONG' }],
        [{ ...good, audience: null }, { audience: 'INVALID_TYPE' }],
        [{ ...good, displayOrder: null }, { displayOrder: 'INVALID_TYPE' }],
        [{ ...good, audience: 4 }, { audience: 'INVALID_CODE' }],
        [{ ...good, displayOrder: 1000 }, { displayOrder: 'OUT_OF_RANGE' }],
        [{ ...good, displayOrder: -1 }, { displayOrder: 'OUT_OF_RANGE' }],
        [{ ...good, displayOrder: '2' }, { displayOrder: 'INVALID_TYPE' }],
      ];
      for (const [fields, expected] of cases) {
        const res = await api('post', '/v1/ad-banners', owner.token, fields);
        expect([JSON.stringify(fields), res.status, fieldsOf(res)]).toEqual([
          JSON.stringify(fields),
          400,
          expected,
        ]);
      }
      expect(await list()).toEqual([]);
    });

    it('wants a Ready banner picture the caller sent: another kind, another person’s, another Institution’s, or one not confirmed is refused', async () => {
      const event = await kit.readyFile(
        owner.token,
        first,
        { purpose: 10, contentType: 'image/jpeg', fileName: 'e.jpg' },
        true,
      );
      const notMine = await picture(owner.token);
      const elsewhere = await picture(owner.token, second);
      const pending = (
        await api('post', '/v1/files/uploads', owner.token, {
          purpose: 11,
          institutionId: first,
          contentType: 'image/jpeg',
          sizeBytes: JPEG.length,
          fileName: 'p.jpg',
        })
      ).body.data as unknown as { fileId: string };
      const make = async (imageFileId: string, token = owner.token, institutionId = first) =>
        api('post', '/v1/ad-banners', token, {
          ...(await body(token, { imageFileId }, institutionId)),
          imageFileId,
        });
      const wrongKind = await make(event);
      expect([wrongKind.status, fieldsOf(wrongKind)]).toEqual([
        400,
        { imageFileId: 'INVALID_VALUE' },
      ]);
      const another = await make(notMine, firstAdmin.token);
      expect([another.status, fieldsOf(another)]).toEqual([400, { imageFileId: 'INVALID_VALUE' }]);
      const other = await make(elsewhere);
      expect([other.status, fieldsOf(other)]).toEqual([400, { imageFileId: 'INVALID_VALUE' }]);
      expect((await make(pending.fileId)).status).toBe(422);
      expect((await make(missing)).status).toBe(404);
      expect((await make(notMine, otherOwner.token)).status).toBe(404);
      expect((await make(notMine)).status).toBe(201);
    });

    it('takes a Society banner with the picture of any Institution the Owner reached', async () => {
      const file = await picture(owner.token, second);
      const res = await api('post', '/v1/ad-banners', owner.token, {
        ...(await body(owner.token, { scope: 1, institutionId: undefined, imageFileId: file })),
      });
      expect(res.status).toBe(201);
    });

    it('writes an audit entry carrying the Institution of an Institution banner', async () => {
      const banner = await added({ title: 'Audited' });
      const society = await added({ scope: 1, institutionId: undefined, title: 'Wide' });
      expect(await audit(banner.id)).toEqual([
        expect.objectContaining({ action: 'ad_banner.created', institution_id: first }),
      ]);
      expect(await audit(society.id)).toEqual([
        expect.objectContaining({ action: 'ad_banner.created', institution_id: null }),
      ]);
    });
  });

  describe('ADS-01 list', () => {
    it('lists the banners in the order they are shown, with whether each is live today and whether the caller may change it', async () => {
      const society = await added({
        scope: 1,
        institutionId: undefined,
        title: 'Wide',
        displayOrder: 2,
      });
      const late = await added({
        title: 'Later',
        startDate: '2027-02-01',
        endDate: '2027-02-28',
        displayOrder: 1,
      });
      const ended = await added({
        title: 'Ended',
        startDate: '2026-01-01',
        endDate: '2026-02-01',
        displayOrder: 0,
      });
      const today = await added({
        title: 'Today',
        startDate: '2026-12-05',
        endDate: '2026-12-05',
        displayOrder: 1,
      });
      const rows = await list();
      expect(rows.map((b) => [b.title, b.isLive])).toEqual([
        ['Ended', false],
        ['Today', true],
        ['Later', false],
        ['Wide', true],
      ]);
      expect(rows.map((b) => b.id)).toEqual([ended.id, today.id, late.id, society.id]);
      const asAdmin = await list('', firstAdmin.token);
      expect(asAdmin.map((b) => [b.title, b.canEdit])).toEqual([
        ['Ended', true],
        ['Today', true],
        ['Later', true],
        ['Wide', false],
      ]);
    });

    it('shows an Admin the Society’s banners and their Institutions’ only, and nothing of another Society', async () => {
      await added({ title: 'Wide', scope: 1, institutionId: undefined });
      await added({ title: 'First' });
      await added({ title: 'Second' }, owner.token, second);
      expect((await list('', firstAdmin.token)).map((b) => b.title).toSorted()).toEqual([
        'First',
        'Wide',
      ]);
      expect((await list('', secondAdmin.token)).map((b) => b.title).toSorted()).toEqual([
        'Second',
        'Wide',
      ]);
      expect((await list('', owner.token)).map((b) => b.title).toSorted()).toEqual([
        'First',
        'Second',
        'Wide',
      ]);
      expect(await list('', otherOwner.token)).toEqual([]);
    });

    it('narrows to an Institution and the Society’s when one is named, and answers 404 for one the caller does not reach', async () => {
      await added({ title: 'Wide', scope: 1, institutionId: undefined });
      await added({ title: 'First' });
      await added({ title: 'Second' }, owner.token, second);
      expect((await list(`?institutionId=${first}`)).map((b) => b.title).toSorted()).toEqual([
        'First',
        'Wide',
      ]);
      expect(
        (await api('get', `/v1/ad-banners?institutionId=${second}`, firstAdmin.token)).status,
      ).toBe(404);
      expect((await api('get', '/v1/ad-banners?institutionId=nope', owner.token)).status).toBe(400);
    });

    it('does not list a removed banner, and is for the Owner and the Admin alone', async () => {
      const banner = await added();
      await api('delete', `/v1/ad-banners/${banner.id}`, owner.token);
      expect(await list()).toEqual([]);
      for (const token of [teacherToken, admin]) {
        expect((await api('get', '/v1/ad-banners', token)).status).toBe(403);
      }
    });
  });

  describe('ADS-03 edit', () => {
    it('changes what is sent, keeps the rest, takes a link away with null, and counts a version', async () => {
      const banner = await added({
        linkUrl: 'https://a.example/x',
        sourceImageUrl: 'https://cdn.example/a.jpg',
      });
      const res = await edit(banner.id, {
        version: 1,
        title: 'New title',
        audience: 3,
        linkUrl: null,
        displayOrder: 5,
      });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        title: 'New title',
        audience: 3,
        linkUrl: null,
        sourceImageUrl: 'https://cdn.example/a.jpg',
        displayOrder: 5,
        startDate: '2026-12-01',
        version: 2,
      });
      const entries = await audit(banner.id);
      expect(entries.map((e) => e.action).toSorted()).toEqual([
        'ad_banner.created',
        'ad_banner.updated',
      ]);
    });

    it('writes nothing for a request that changes nothing', async () => {
      const banner = await added({ linkUrl: 'https://a.example/x' });
      const same = await edit(banner.id, {
        version: 1,
        title: banner.title,
        linkUrl: 'https://a.example/x',
      });
      expect([same.status, same.body.data.version]).toEqual([200, 1]);
      expect(await audit(banner.id)).toHaveLength(1);
    });

    it('swaps the picture for another Ready one of the caller’s, and refuses one that is not', async () => {
      const banner = await added();
      const fresh = await picture(owner.token);
      const res = await edit(banner.id, { version: 1, imageFileId: fresh });
      expect((res.body.data as unknown as Banner).image?.id).toBe(fresh);
      const event = await kit.readyFile(
        owner.token,
        first,
        { purpose: 10, contentType: 'image/jpeg', fileName: 'e.jpg' },
        true,
      );
      const bad = await edit(banner.id, { version: 2, imageFileId: event });
      expect([bad.status, fieldsOf(bad)]).toEqual([400, { imageFileId: 'INVALID_VALUE' }]);
      const elsewhere = await picture(owner.token, second);
      const other = await edit(banner.id, { version: 2, imageFileId: elsewhere });
      expect([other.status, fieldsOf(other)]).toEqual([400, { imageFileId: 'INVALID_VALUE' }]);
    });

    it('refuses a stale version (409), dates that do not fit (400) and what is not an edit (400)', async () => {
      const banner = await added();
      await edit(banner.id, { version: 1, title: 'Two' });
      const stale = await edit(banner.id, { version: 1, title: 'Three' });
      expect([stale.status, stale.body.code]).toEqual([409, 'VERSION_CONFLICT']);
      const dates = await edit(banner.id, { version: 2, endDate: '2026-11-01' });
      expect([dates.status, fieldsOf(dates)]).toEqual([400, { endDate: 'OUT_OF_RANGE' }]);
      const cases: [object, Record<string, string>][] = [
        [{}, { version: 'REQUIRED' }],
        [{ version: 2, title: '' }, { title: 'REQUIRED' }],
        [{ version: 2, title: null }, { title: 'INVALID_TYPE' }],
        [{ version: 2, imageFileId: null }, { imageFileId: 'INVALID_FORMAT' }],
        [{ version: 2, startDate: null }, { startDate: 'INVALID_TYPE' }],
        [{ version: 2, endDate: null }, { endDate: 'INVALID_TYPE' }],
        [{ version: 2, audience: null }, { audience: 'INVALID_TYPE' }],
        [{ version: 2, displayOrder: null }, { displayOrder: 'INVALID_TYPE' }],
        [{ version: 2, linkUrl: 'http://x.example' }, { linkUrl: 'INVALID_FORMAT' }],
        [{ version: 2, scope: 1 }, { scope: 'FIELD_NOT_ALLOWED' }],
        [{ version: 2, institutionId: second }, { institutionId: 'FIELD_NOT_ALLOWED' }],
      ];
      for (const [fields, expected] of cases) {
        const res = await edit(banner.id, fields);
        expect([res.status, fieldsOf(res)]).toEqual([400, expected]);
      }
    });

    it('lets an Admin change their Institution’s banner and not the Society’s (403), another Institution’s is 404, and a teacher is refused', async () => {
      const society = await added({ scope: 1, institutionId: undefined });
      const mine = await added({}, owner.token, first);
      const theirs = await added({}, owner.token, second);
      expect((await edit(mine.id, { version: 1, title: 'Edited' }, firstAdmin.token)).status).toBe(
        200,
      );
      const wide = await edit(society.id, { version: 1, title: 'Edited' }, firstAdmin.token);
      expect([wide.status, wide.body.code]).toEqual([403, 'SCOPE_NOT_ALLOWED']);
      expect((await edit(theirs.id, { version: 1, title: 'x' }, firstAdmin.token)).status).toBe(
        404,
      );
      expect((await edit(mine.id, { version: 2, title: 'x' }, otherOwner.token)).status).toBe(404);
      expect((await edit(mine.id, { version: 2, title: 'x' }, teacherToken)).status).toBe(403);
      expect((await edit(missing, { version: 1, title: 'x' })).status).toBe(404);
      expect((await edit(society.id, { version: 1, title: 'By the Owner' })).status).toBe(200);
    });
  });

  describe('ADS-04 remove', () => {
    it('deactivates a banner and answers its ID, and a second remove is 404', async () => {
      const banner = await added();
      const res = await api('delete', `/v1/ad-banners/${banner.id}`, owner.token);
      expect([res.status, res.body.data]).toEqual([200, { id: banner.id, status: 0 }]);
      expect((await api('delete', `/v1/ad-banners/${banner.id}`, owner.token)).status).toBe(404);
      expect((await edit(banner.id, { version: 2, title: 'x' })).status).toBe(404);
      const rows = await database.transaction(
        { societyId: societyA, institutionIds: [first], roleCode: 2 },
        async (tx) =>
          (
            await sql<{
              status: number;
            }>`select status from ad_banners where id = ${banner.id}`.execute(tx)
          ).rows,
      );
      expect(rows).toEqual([{ status: 0 }]);
      expect((await audit(banner.id)).map((e) => e.action).toSorted()).toEqual([
        'ad_banner.created',
        'ad_banner.deactivated',
      ]);
    });

    it('is for the Owner of any banner and an Admin of their Institution’s only', async () => {
      const society = await added({ scope: 1, institutionId: undefined });
      const mine = await added({});
      const theirs = await added({}, owner.token, second);
      const wide = await api('delete', `/v1/ad-banners/${society.id}`, firstAdmin.token);
      expect([wide.status, wide.body.code]).toEqual([403, 'SCOPE_NOT_ALLOWED']);
      expect((await api('delete', `/v1/ad-banners/${theirs.id}`, firstAdmin.token)).status).toBe(
        404,
      );
      expect((await api('delete', `/v1/ad-banners/${mine.id}`, teacherToken)).status).toBe(403);
      expect((await api('delete', `/v1/ad-banners/${mine.id}`, firstAdmin.token)).status).toBe(200);
      expect((await api('delete', `/v1/ad-banners/${society.id}`, owner.token)).status).toBe(200);
    });
  });

  describe('in the database', () => {
    it('lets only an Owner or an Admin write, and only the Owner write a Society banner, even past the service', async () => {
      const file = await picture(owner.token);
      await expect(insertBanner(asRole(2, [first, second]), null, file)).resolves.toBeDefined();
      await expect(insertBanner(asRole(3, [first]), first, file)).resolves.toBeDefined();
      await expect(insertBanner(asRole(3, [first]), null, file)).rejects.toThrow(
        /row-level security/,
      );
      await expect(insertBanner(asRole(3, [first]), second, file)).rejects.toThrow(
        /row-level security/,
      );
      await expect(insertBanner(asRole(4, [first]), first, file)).rejects.toThrow(
        /row-level security/,
      );
      await expect(insertBanner(asRole(1, []), first, file)).rejects.toThrow(/row-level security/);
    });

    it('shows a parent the live-for-parents banners of their child’s Institution and the Society’s, and the pictures of those only', async () => {
      const child = newId();
      await database.transaction(asRole(2, [first]), (tx) =>
        sql`insert into students (id, society_id, institution_id, first_name)
          values (${child}, ${societyA}, ${first}, 'Diya')`.execute(tx),
      );
      const everyone = await added({ title: 'Everyone' });
      const parents = await added({ title: 'Parents', audience: 2 });
      const staffOnly = await added({ title: 'Staff only', audience: 3 });
      const removed = await added({ title: 'Removed' });
      await api('delete', `/v1/ad-banners/${removed.id}`, owner.token);
      await added({ title: 'Other school' }, owner.token, second);
      const wide = await added({ title: 'Wide', scope: 1, institutionId: undefined });
      // A parent's session has no Society of its own, only its children (API design 6.4).
      const parent = { personId: newId(), roleCode: 5, childIds: [child] };
      const seen = await database.transaction(parent, async (tx) => ({
        titles: (
          await sql<{ title: string }>`select title from ad_banners order by title`.execute(tx)
        ).rows.map((r) => r.title),
        pictures: (
          await sql<{ id: string }>`select id from files where purpose = 11`.execute(tx)
        ).rows.map((r) => r.id),
      }));
      expect(seen.titles).toEqual(['Everyone', 'Parents', 'Wide']);
      expect(seen.pictures.toSorted()).toEqual(
        [everyone, parents, wide].map((banner) => banner.image!.id).toSorted(),
      );
      expect(seen.pictures).not.toContain(staffOnly.image!.id);
      const stranger = { ...parent, childIds: [] };
      expect(
        await database.transaction(
          stranger,
          async (tx) => (await sql`select 1 from ad_banners`.execute(tx)).rows.length,
        ),
      ).toBe(0);
    });

    it('shows a banner to its Society and Institution and to nobody else, never lets the app role delete one', async () => {
      await added({ title: 'First' });
      await added({ title: 'Wide', scope: 1, institutionId: undefined });
      const titles = (tenant: object) =>
        database.transaction(tenant, async (tx) =>
          (
            await sql<{ title: string }>`select title from ad_banners order by title`.execute(tx)
          ).rows.map((r) => r.title),
        );
      expect(await titles(asRole(2, [first, second]))).toEqual(['First', 'Wide']);
      expect(await titles(asRole(4, [first]))).toEqual(['First', 'Wide']);
      expect(await titles(asRole(4, [second]))).toEqual(['Wide']);
      expect(
        await titles({
          societyId: '00000000-0000-7000-8000-0000000000aa',
          institutionIds: [first],
          roleCode: 2,
        }),
      ).toEqual([]);
      await expect(
        database.transaction(asRole(2, [first]), (tx) => sql`delete from ad_banners`.execute(tx)),
      ).rejects.toThrow(/permission denied/);
    });
  });

  describe('the sweep', () => {
    it('gives up a banner picture no banner points at any more, and keeps the one a banner holds', async () => {
      const banner = await added();
      const orphan = await picture(owner.token);
      await sql`update files set confirmed_at = now() - interval '3 days' where purpose = 11 and society_id = ${societyA}`.execute(
        ownerDb,
      );
      await sql`select maintenance.expire_files(30, 24)`.execute(ownerDb);
      const rows = (
        await sql<{ id: string; delete_after: Date | null }>`
          select id, delete_after from files where purpose = 11 and society_id = ${societyA}`.execute(
          ownerDb,
        )
      ).rows;
      const byId = new Map(rows.map((r) => [r.id, r.delete_after]));
      expect(byId.get(banner.image!.id)).toBeNull();
      expect(byId.get(orphan)).not.toBeNull();
    });
  });

  describe('FIL-04 import a picture from a link', () => {
    it('copies the picture into the public store and answers a Ready banner picture a banner can use', async () => {
      vi.spyOn(fetcher, 'fetch').mockResolvedValue({ bytes: JPEG, contentType: 'image/jpeg' });
      const res = await importFrom(owner.token, 'https://cdn.example/banner.jpg');
      expect(res.status).toBe(201);
      const file = res.body.data as unknown as {
        id: string;
        purpose: number;
        fileStatus: number;
        contentType: string;
        sizeBytes: number;
        url: string;
      };
      expect(file).toMatchObject({
        purpose: 11,
        fileStatus: 2,
        contentType: 'image/jpeg',
        sizeBytes: JPEG.length,
      });
      expect(file.url).toContain('/public/');
      expect(file).not.toHaveProperty('objectKey');
      const banner = await api('post', '/v1/ad-banners', owner.token, {
        scope: 2,
        institutionId: first,
        title: 'Imported',
        imageFileId: file.id,
        sourceImageUrl: 'https://cdn.example/banner.jpg',
        startDate: '2026-12-01',
        endDate: '2026-12-31',
      });
      expect(banner.status).toBe(201);
      expect((banner.body.data as unknown as Banner).image?.url).toBe(file.url);
    });

    it('is for the Owner and an Admin of an Institution they reach (404 otherwise) and refuses a teacher and the Super Admin', async () => {
      const spy = vi
        .spyOn(fetcher, 'fetch')
        .mockResolvedValue({ bytes: JPEG, contentType: 'image/jpeg' });
      expect((await importFrom(firstAdmin.token, 'https://cdn.example/a.jpg')).status).toBe(201);
      expect((await importFrom(firstAdmin.token, 'https://cdn.example/a.jpg', second)).status).toBe(
        404,
      );
      expect((await importFrom(otherOwner.token, 'https://cdn.example/a.jpg')).status).toBe(404);
      expect((await importFrom(teacherToken, 'https://cdn.example/a.jpg')).status).toBe(403);
      expect((await importFrom(admin, 'https://cdn.example/a.jpg')).status).toBe(403);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('answers 422 URL_NOT_ALLOWED and URL_FETCH_FAILED and leaves no file behind', async () => {
      const spy = vi.spyOn(fetcher, 'fetch');
      spy.mockRejectedValueOnce(new UrlNotAllowed());
      const denied = await importFrom(owner.token, 'https://cdn.example/a.jpg');
      expect([denied.status, denied.body.code]).toEqual([422, 'URL_NOT_ALLOWED']);
      spy.mockRejectedValueOnce(new UrlFetchFailed());
      const failed = await importFrom(owner.token, 'https://cdn.example/a.jpg');
      expect([failed.status, failed.body.code]).toEqual([422, 'URL_FETCH_FAILED']);
      const rows =
        await sql`select 1 from files where society_id = ${societyA} and purpose = 11`.execute(
          ownerDb,
        );
      expect(rows.rows).toEqual([]);
    });

    it('refuses, with the real fence and no network, every address that points inward or is not plain https', async () => {
      for (const url of [
        'http://example.com/a.jpg',
        'https://user:pass@example.com/a.jpg',
        'https://example.com:8443/a.jpg',
        'https://127.0.0.1/a.jpg',
        'https://10.0.0.5/a.jpg',
        'https://169.254.169.254/latest/meta-data/',
        'https://[::1]/a.jpg',
        'https://[::ffff:7f00:1]/a.jpg',
        'https://192.168.1.1/a.jpg',
        'file:///etc/passwd',
        `https://example.com/${'a'.repeat(2100)}`,
      ]) {
        t.clock.advance(15_000);
        const res = await importFrom(owner.token, url);
        expect([url.slice(0, 40), res.status, res.body.code]).toEqual([
          url.slice(0, 40),
          422,
          'URL_NOT_ALLOWED',
        ]);
      }
    });

    it('wants a link and an Institution (400)', async () => {
      const cases: [object, Record<string, string>][] = [
        [{ institutionId: first }, { url: 'REQUIRED' }],
        [{ institutionId: first, url: '   ' }, { url: 'REQUIRED' }],
        [{ institutionId: first, url: 5 }, { url: 'INVALID_TYPE' }],
        [{ url: 'https://cdn.example/a.jpg' }, { institutionId: 'REQUIRED' }],
        [
          { institutionId: 'nope', url: 'https://cdn.example/a.jpg' },
          { institutionId: 'INVALID_FORMAT' },
        ],
      ];
      for (const [fields, expected] of cases) {
        const res = await api('post', '/v1/files/import-from-url', owner.token, fields);
        expect([res.status, fieldsOf(res)]).toEqual([400, expected]);
      }
    });

    it('takes 5 tries a minute and answers 429 with the wait for the sixth', async () => {
      vi.spyOn(fetcher, 'fetch').mockRejectedValue(new UrlNotAllowed());
      for (let i = 0; i < 5; i += 1) {
        expect((await importFrom(owner.token, 'https://cdn.example/a.jpg')).status).toBe(422);
      }
      const sixth = await importFrom(owner.token, 'https://cdn.example/a.jpg');
      expect([sixth.status, sixth.body.code]).toEqual([429, 'RATE_LIMITED']);
      expect(Number(sixth.headers['retry-after'])).toBeGreaterThan(0);
      expect((await importFrom(firstAdmin.token, 'https://cdn.example/a.jpg')).status).toBe(422);
    });
  });
});
