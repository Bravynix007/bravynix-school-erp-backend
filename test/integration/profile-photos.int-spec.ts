import { Kysely, PostgresDialect, sql } from 'kysely';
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
import {
  SchoolKit,
  succeeded,
  type SchoolStaff,
  type SchoolStudent,
} from '../support/school-kit.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const TEACHER = 4;
const STUDENT_PHOTO = 3;
const STAFF_PHOTO = 4;

/**
 * Profile photos (API design 15.2, purposes 3 and 4): STF-16 sets a staff member's photo, for the admins and for the
 * staff member themselves, and FIL-03 opens a photo for the staff member it shows and for the teachers of the student
 * it shows.
 */
describe('profile photos of staff and students', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let owner: SignedInPerson;
  let societyId: string;
  let first: string;
  let meera: SchoolStaff;
  let dev: SchoolStaff;
  let diya: SchoolStudent;
  let ravi: SchoolStudent;

  const asTeacher = (staff: SchoolStaff) => kit.actingAs(staff.person.email, TEACHER, societyId);
  const photo = (token: string, purpose = STAFF_PHOTO, institutionId = first) =>
    kit.readyFile(token, institutionId, { purpose, contentType: 'image/jpeg' }, true);
  const setPhoto = (staff: SchoolStaff, photoFileId: unknown, token = owner.token) =>
    api('put', `/v1/staff/${staff.id}/photo`, token, { photoFileId });
  const profile = (staff: SchoolStaff, token = owner.token) =>
    api('get', `/v1/staff/${staff.id}`, token);
  const open = (fileId: string, token: string) => api('get', `/v1/files/${fileId}/download`, token);
  const audit = async (entityId: string) =>
    (
      await readAuditRows<{ action: string; old_values: unknown; new_values: unknown }>(
        ownerDb,
        sql`entity_id = ${entityId}`,
      )
    ).map((e) => ({ action: e.action, before: e.old_values, after: e.new_values }));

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
    const admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    const classes = await kit.masters(admin, 'predefined-classes');
    const sectionCodes = await kit.masters(admin, 'predefined-sections');
    societyId = await kit.society(admin);
    owner = await fixtures.owner(societyId);
    first = await kit.institution(owner.token, categoryId);
    const year = await kit.year(owner.token, first);
    const class9 = await kit.klass(owner.token, first, classes.find((c) => c.code === 'C09')!.id);
    const sectionA = await kit.section(
      owner.token,
      class9,
      sectionCodes.find((s) => s.code === 'A')!.id,
    );
    const sectionB = await kit.section(
      owner.token,
      class9,
      sectionCodes.find((s) => s.code === 'B')!.id,
    );
    meera = await kit.staff(owner.token, first, categoryId, { firstName: 'Meera' });
    dev = await kit.staff(owner.token, first, categoryId, { firstName: 'Dev' });
    succeeded(
      await api('put', `/v1/staff/${meera.id}/class-teacher`, owner.token, {
        academicYearId: year,
        sectionId: sectionA,
      }),
      200,
      'Meera leads 9A',
    );
    diya = await kit.student(owner.token, first, {
      academicYearId: year,
      classId: class9,
      sectionId: sectionA,
    });
    ravi = await kit.student(owner.token, first, {
      academicYearId: year,
      classId: class9,
      sectionId: sectionB,
    });
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('STF-16 a staff member’s photo', () => {
    it('lets a teacher upload and set their own photo, open it, and audits the change', async () => {
      const teacher = await asTeacher(meera);
      const fileId = await photo(teacher);
      const before = (await profile(meera)).body.data.version as number;

      const res = await setPhoto(meera, fileId, teacher);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ id: meera.id, photoFileId: fileId });
      expect(res.body.data).not.toHaveProperty('aadhaarMasked');
      expect((await profile(meera)).body.data).toMatchObject({
        photoFileId: fileId,
        version: before + 1,
      });
      expect(await audit(meera.id)).toContainEqual({
        action: 'staff.updated',
        before: { photoFileId: null },
        after: { photoFileId: fileId },
      });

      expect((await open(fileId, teacher)).status).toBe(200);
      expect((await open(fileId, owner.token)).status).toBe(200);
      expect((await open(fileId, await asTeacher(dev))).status).toBe(404);
    });

    it('is 404 for a teacher on a colleague’s record, and a teacher uploads no other purpose', async () => {
      const teacher = await asTeacher(meera);
      expect((await setPhoto(dev, await photo(teacher), teacher)).status).toBe(404);
      const asked = await api('post', '/v1/files/uploads', teacher, {
        purpose: STUDENT_PHOTO,
        institutionId: first,
        contentType: 'image/jpeg',
        sizeBytes: 64,
        fileName: 'photo.jpg',
      });
      expect(asked.status).toBe(403);
    });

    it('lets an admin set and take off a photo; the same photo again writes nothing', async () => {
      const fileId = await photo(owner.token);
      expect((await setPhoto(dev, fileId)).body.data.photoFileId).toBe(fileId);
      const version = (await profile(dev)).body.data.version as number;
      expect((await setPhoto(dev, fileId)).body.data.version).toBe(version);

      const cleared = await setPhoto(dev, null);
      expect(cleared.status).toBe(200);
      expect(cleared.body.data.photoFileId).toBeNull();
      // Nothing points at the old photo any more, so the staff member it showed cannot open it.
      expect((await open(fileId, await asTeacher(dev))).status).toBe(404);
    });

    it('refuses a file of another purpose and a photo another record holds, and a missing key', async () => {
      const studentPhoto = await photo(owner.token, STUDENT_PHOTO);
      const refused = await setPhoto(meera, studentPhoto);
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe('VALIDATION_FAILED');

      const taken = await photo(owner.token);
      succeeded(await setPhoto(meera, taken), 200, 'Meera’s photo');
      expect((await setPhoto(dev, taken)).status).toBe(400);

      expect((await api('put', `/v1/staff/${dev.id}/photo`, owner.token, {})).status).toBe(400);
    });
  });

  describe('FIL-03 a student’s photo for a teacher', () => {
    it('opens for the teacher of the student’s section and for no other teacher', async () => {
      const diyaPhoto = await photo(owner.token, STUDENT_PHOTO);
      const raviPhoto = await photo(owner.token, STUDENT_PHOTO);
      for (const [student, fileId] of [
        [diya, diyaPhoto],
        [ravi, raviPhoto],
      ] as const) {
        succeeded(
          await api('patch', `/v1/students/${student.id}`, owner.token, {
            version: student.version,
            photoFileId: fileId,
          }),
          200,
          'student photo',
        );
      }
      const teacher = await asTeacher(meera);
      expect((await open(diyaPhoto, teacher)).status).toBe(200);
      expect((await open(raviPhoto, teacher)).status).toBe(404);
      expect((await open(diyaPhoto, await asTeacher(dev))).status).toBe(404);
    });

    it('stops opening the photo of a student once they are deactivated, though they were in the section this year', async () => {
      const diyaPhoto = await photo(owner.token, STUDENT_PHOTO);
      succeeded(
        await api('patch', `/v1/students/${diya.id}`, owner.token, {
          version: diya.version,
          photoFileId: diyaPhoto,
        }),
        200,
        'student photo',
      );
      const teacher = await asTeacher(meera);
      expect((await open(diyaPhoto, teacher)).status).toBe(200);

      succeeded(await api('delete', `/v1/students/${diya.id}?reason=1`, owner.token), 200, 'left');
      // The placement of the year is still there, so only the student's own status keeps the teacher out.
      expect((await open(diyaPhoto, teacher)).status).toBe(404);
      expect((await open(diyaPhoto, owner.token)).status).toBe(200);
    });
  });
});
