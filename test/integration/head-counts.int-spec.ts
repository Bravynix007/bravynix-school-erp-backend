import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { newId } from '../../src/common/ids/ids.js';
import { createPool, DatabaseService } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures } from '../support/platform-fixtures.js';
import { SchoolKit, succeeded } from '../support/school-kit.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');

interface Counts {
  id: string;
  activeStudents: number;
  activeStaff: number;
}

const people = (row: Counts) => [row.activeStudents, row.activeStaff];

describe('the active students and staff Super Admin sees (API design 10.4n)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let admin: string;

  /** A Society with two Institutions: three students and two staff in the first, one of each in the second. */
  let world: {
    societyId: string;
    societyCode: string;
    owner: { token: string; person: string };
    first: string;
    second: string;
    studentsBefore: number;
  };

  const data = async <T>(path: string) => {
    const res = succeeded(await api('get', path, admin), 200, path);
    return res.body.data as unknown as T;
  };

  const dashboardStudents = async () =>
    (await data<{ activeStudents: number }>('/v1/platform/dashboard')).activeStudents;

  const societyInList = async () =>
    (await data<Counts[]>(`/v1/platform/societies?q=${world.societyCode}`)).find(
      (row) => row.id === world.societyId,
    )!;

  const societyDetail = () =>
    data<Counts & { institutions: Counts[] }>(`/v1/platform/societies/${world.societyId}`);

  const institutionList = () =>
    data<Counts[]>(`/v1/platform/institutions?societyId=${world.societyId}&sort=createdAt`);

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
    await clearLoginState(ownerDb);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);

    const studentsBefore = await dashboardStudents();
    const societyId = await kit.society(admin);
    const societyCode = (await data<{ code: string }>(`/v1/platform/societies/${societyId}`)).code;
    const owner = await fixtures.owner(societyId);
    const category = (await kit.masters(owner.token, 'class-categories'))[0]!.id;
    const predefinedSection = (await kit.masters(owner.token, 'predefined-sections'))[0]!.id;
    const school = async (students: number, staff: number) => {
      const institutionId = await kit.institution(owner.token, category);
      const academicYearId = await kit.year(owner.token, institutionId);
      const predefined = (await kit.masters(owner.token, 'predefined-classes')).find(
        (entry) => (entry as { classCategoryId?: string }).classCategoryId === category,
      )!;
      const classId = await kit.klass(owner.token, institutionId, predefined.id);
      const sectionId = await kit.section(owner.token, classId, predefinedSection);
      for (let n = 0; n < students; n += 1) {
        await kit.student(owner.token, institutionId, { academicYearId, classId, sectionId });
      }
      for (let n = 0; n < staff; n += 1) {
        await kit.staff(owner.token, institutionId, category);
      }
      return institutionId;
    };
    const first = await school(3, 2);
    const second = await school(1, 1);
    world = { societyId, societyCode, owner, first, second, studentsBefore };
  });

  afterAll(async () => {
    await kit.cleanup(ownerDb);
    await t.close();
    await ownerDb.destroy();
  });

  it('counts them in every place that shows them, and leaves out whoever is no longer active', async () => {
    // One student and one staff member of the first Institution leave, written as its Owner.
    await t.app.get(DatabaseService).transaction(
      {
        personId: world.owner.person,
        roleCode: 2,
        societyId: world.societyId,
        institutionIds: [world.first],
      },
      async (tx) => {
        const student = await sql`update students
              set status = 0, inactive_reason = 1, inactive_at = now()
            where id = (select id from students where institution_id = ${world.first} limit 1)`.execute(
          tx,
        );
        const staff = await sql`update staff_members set status = 0
            where id = (select id from staff_members
                         where home_institution_id = ${world.first} limit 1)`.execute(tx);
        expect([student.numAffectedRows, staff.numAffectedRows]).toEqual([1n, 1n]);
      },
    );

    const listed = await institutionList();
    expect(listed.map((row) => [row.id, ...people(row)])).toEqual([
      [world.first, 2, 1],
      [world.second, 1, 1],
    ]);
    expect(people(await data<Counts>(`/v1/platform/institutions/${world.first}`))).toEqual([2, 1]);
    expect(people(await societyInList())).toEqual([3, 2]);
    const detail = await societyDetail();
    expect(people(detail)).toEqual([3, 2]);
    expect(detail.institutions.map(people).toSorted()).toEqual([
      [1, 1],
      [2, 1],
    ]);
    expect((await dashboardStudents()) - world.studentsBefore).toBe(3);
  });

  it('starts a platform due from the active students, with no note needed for that number', async () => {
    succeeded(
      await api('post', `/v1/platform/institutions/${world.first}/price-rates`, admin, {
        ratePerStudentAmount: '50.00',
        effectiveFromDate: '2026-04-01',
      }),
      201,
      'rate',
    );
    const period = { periodStartDate: '2026-04-01', periodEndDate: '2027-03-31' };
    const quote = await data<{ studentCountAuto: number; baseAmount: string }>(
      `/v1/platform/institutions/${world.first}/due-quote?${new URLSearchParams(period).toString()}`,
    );
    expect(quote).toMatchObject({ studentCountAuto: 2, baseAmount: '100.00' });

    const raised = await request(t.app.getHttpServer())
      .post('/v1/platform/dues')
      .set('Authorization', `Bearer ${admin}`)
      .set('Idempotency-Key', newId())
      .send({ institutionId: world.first, ...period, studentCount: 2 });
    expect(raised.status).toBe(201);
    expect(raised.body.data).toMatchObject({
      studentCountAuto: 2,
      studentCount: 2,
      totalAmount: '100.00',
    });
  });

  it('leaves a deactivated Institution out of the totals, and still shows its own people', async () => {
    succeeded(
      await api('delete', `/v1/institutions/${world.second}`, world.owner.token),
      200,
      'deactivate',
    );

    expect(people(await societyInList())).toEqual([2, 1]);
    const detail = await societyDetail();
    expect(people(detail)).toEqual([2, 1]);
    expect(people(detail.institutions.find((row) => row.id === world.second)!)).toEqual([1, 1]);
    expect((await dashboardStudents()) - world.studentsBefore).toBe(2);
  });

  it('answers the database function to Super Admin only', async () => {
    const database = t.app.get(DatabaseService);
    const count = (roleCode: number | undefined) =>
      database.transaction(
        { personId: world.owner.person, roleCode, societyId: world.societyId },
        (tx) => sql`select * from maintenance.head_counts(${[world.first]}::uuid[])`.execute(tx),
      );
    await expect(count(2)).rejects.toMatchObject({ code: '42501' });
    await expect(count(undefined)).rejects.toMatchObject({ code: '42501' });
    await expect(count(1)).resolves.toMatchObject({
      rows: [{ institution_id: world.first, students: 2, staff: 1 }],
    });
  });
});
