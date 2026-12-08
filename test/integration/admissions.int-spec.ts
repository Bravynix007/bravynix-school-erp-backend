import { Kysely, PostgresDialect, sql } from 'kysely';
import { newId } from '../../src/common/ids/ids.js';
import { EnquiryReminderSweep } from '../../src/modules/admissions/enquiry-reminder.sweep.js';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { JobRunner } from '../../src/platform/jobs/index.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { readAuditRows } from '../support/audit-rows.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit, type SchoolStaff } from '../support/school-kit.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const missing = '00000000-0000-7000-8000-00000000ffff';
const TEACHER = 4;
const TODAY = '2026-12-05';

interface Enquiry {
  id: string;
  enquiryNo: string;
  institutionId: string;
  academicYearId: string;
  studentFirstName: string;
  studentLastName: string | null;
  class: { id: string; name: string };
  studentPhone: { countryCode: string; number: string };
  email: string;
  enquiryStatus: number;
  followUpDate: string | null;
  remarks: string | null;
  fatherName: string | null;
  assignedStaff: { id: string; name: string } | null;
  convertedStudentId: string | null;
  canConvert: boolean;
  status: number;
  version: number;
}

const fieldsOf = (res: { body: { errors?: { field: string; code: string }[] } }) =>
  Object.fromEntries((res.body.errors ?? []).map((e) => [e.field, e.code]));

/**
 * ADM-01 to ADM-07 (API design 10.29, PRD 7.13): enquiries of prospective students, who sees which, the follow-up
 * rules, the link to the student an admitted enquiry becomes, and the daily reminder to the assigned staff.
 */
describe('admissions (PRD 7.13, API design 10.29)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let jobs: JobRunner;
  let sweep: EnquiryReminderSweep;
  let admin: string;

  let societyA: string;
  let first: string;
  let second: string;
  let year: string;
  let classId: string;
  let sectionId: string;
  let otherClassId: string;
  let owner: SignedInPerson;
  let firstAdmin: SignedInPerson;
  let secondAdmin: SignedInPerson;
  let otherOwner: SignedInPerson;
  let anna: SchoolStaff;
  let annaToken: string;
  let ben: SchoolStaff;
  let benToken: string;
  let secondTeacher: SchoolStaff;

  const quick = (fields: object = {}) => ({
    institutionId: first,
    studentFirstName: 'Aarav',
    classId,
    studentPhone: { countryCode: '91', number: '9876500100' },
    email: 'Aarav.Parent@Example.com',
    ...fields,
  });
  const add = (fields: object = {}, token = owner.token) =>
    api('post', '/v1/admission-enquiries', token, quick(fields));
  const added = async (fields: object = {}, token = owner.token) => {
    const res = await add(fields, token);
    expect(res.status).toBe(201);
    return res.body.data as unknown as Enquiry;
  };
  const list = async (query = '', token = owner.token) => {
    const res = await api('get', `/v1/admission-enquiries${query}`, token);
    expect(res.status).toBe(200);
    return res;
  };
  const names = async (query = '', token = owner.token) =>
    ((await list(query, token)).body.data as unknown as Enquiry[]).map((e) => e.studentFirstName);
  const follow = (id: string, fields: object, token = owner.token) =>
    api('post', `/v1/admission-enquiries/${id}/follow-up`, token, fields);
  const edit = (id: string, fields: object, token = owner.token) =>
    api('patch', `/v1/admission-enquiries/${id}`, token, fields);
  const draftOf = (id: string, token = owner.token) =>
    api('get', `/v1/admission-enquiries/${id}/student-draft`, token);
  const admitted = async (fields: object = {}) => {
    const enquiry = await added(fields);
    const res = await follow(enquiry.id, { version: enquiry.version, enquiryStatus: 5 });
    expect(res.status).toBe(200);
    return res.body.data as unknown as Enquiry;
  };
  const makeStudent = (enquiryId: string | undefined, fields: object = {}, token = owner.token) =>
    api('post', '/v1/students', token, {
      ...kit.studentBody(first, { academicYearId: year, classId, sectionId }, fields),
      ...(enquiryId ? { fromEnquiryId: enquiryId } : {}),
    });
  const audit = (entityId: string) =>
    readAuditRows<{ action: string; institution_id: string | null }>(
      ownerDb,
      sql`entity_id = ${entityId}`,
    );
  const asRole = (roleCode: number, institutionIds: string[], personId?: string) => ({
    societyId: societyA,
    institutionIds,
    roleCode,
    ...(personId ? { personId } : {}),
  });
  const drain = async () => {
    while (await jobs.runNext()) {
      // the worker writes what the sweep queued
    }
  };

  const inbox = async (token: string) =>
    (await api('get', '/v1/notifications?tab=1&limit=50', token)).body.data as unknown as {
      title: string;
      body: string;
      category: number;
      target: { type: number; id: string } | null;
    }[];
  const sweepAndWrite = async () => {
    const queued = await sweep.run();
    await drain();
    return queued;
  };

  const insertEnquiry = (tenant: ReturnType<typeof asRole>, institutionId: string) =>
    database.transaction(tenant, (tx) =>
      sql`insert into admission_enquiries (society_id, institution_id, academic_year_id, enquiry_no, student_first_name,
          admission_for_class_id, student_country_code, student_phone, email)
        values (${societyA}, ${institutionId}, (select id from academic_years where institution_id = ${institutionId} limit 1),
          ${`X/${newId().slice(-12)}`}, 'Direct', (select id from classes where institution_id = ${institutionId} limit 1),
          '91', '9876500100', 'd@example.com')`.execute(tx),
    );

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    await sql`select maintenance.ensure_inbox_partitions(date '2026-12-01', 1)`.execute(ownerDb);
    t = await createTestApp({ imports: [FixtureModule] });
    database = t.app.get(DatabaseService);
    fixtures = new PlatformFixtures(t, ownerDb);
    api = apiCaller(t);
    kit = new SchoolKit(t, api);
    jobs = t.app.get(JobRunner);
    sweep = t.app.get(EnquiryReminderSweep);
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    t.clock.set(`${TODAY}T05:00:00.000Z`);
    await clearLoginState(ownerDb);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    const predefined = await kit.masters(admin, 'predefined-classes');
    const sections = await kit.masters(admin, 'predefined-sections');
    societyA = await kit.society(admin);
    owner = await fixtures.owner(societyA);
    first = await kit.institution(owner.token, categoryId);
    second = await kit.institution(owner.token, categoryId);
    year = await kit.year(owner.token, first);
    await kit.year(owner.token, second);
    classId = await kit.klass(owner.token, first, predefined.find((c) => c.code === 'C10')!.id);
    otherClassId = await kit.klass(
      owner.token,
      second,
      predefined.find((c) => c.code === 'C10')!.id,
    );
    sectionId = await kit.section(owner.token, classId, sections.find((s) => s.code === 'A')!.id);
    firstAdmin = await fixtures.institutionAdmin(societyA, [first]);
    secondAdmin = await fixtures.institutionAdmin(societyA, [second]);
    otherOwner = await fixtures.owner(await kit.society(admin));
    anna = await kit.staff(owner.token, first, categoryId, { firstName: 'Anna', lastName: 'Rao' });
    ben = await kit.staff(owner.token, first, categoryId, { firstName: 'Ben' });
    secondTeacher = await kit.staff(owner.token, second, categoryId, { firstName: 'Cara' });
    annaToken = await kit.actingAs(anna.person.email, TEACHER, societyA);
    benToken = await kit.actingAs(ben.person.email, TEACHER, societyA);
  });

  afterEach(async () => {
    await drain();
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('ADM-02 add', () => {
    it('numbers each enquiry of the Institution’s year from 1, makes it New in the current year, and answers what it is', async () => {
      const one = await added();
      expect(one).toMatchObject({
        enquiryNo: 'ENQ/2026-27/0001',
        institutionId: first,
        academicYearId: year,
        studentFirstName: 'Aarav',
        class: { id: classId },
        studentPhone: { countryCode: '91', number: '9876500100' },
        email: 'aarav.parent@example.com',
        enquiryStatus: 1,
        followUpDate: null,
        assignedStaff: null,
        convertedStudentId: null,
        canConvert: false,
        status: 1,
        version: 1,
      });
      expect((await added({ studentFirstName: 'Bela' })).enquiryNo).toBe('ENQ/2026-27/0002');
      // The other Institution counts apart.
      const elsewhere = await added(
        { institutionId: second, classId: otherClassId },
        secondAdmin.token,
      );
      expect(elsewhere.enquiryNo).toBe('ENQ/2026-27/0001');
    });

    it('takes the whole enquiry, with an assigned staff member and a follow-up date', async () => {
      const full = await added({
        studentLastName: 'Menon',
        gender: 1,
        dateOfBirth: '2020-05-04',
        fatherName: 'Ravi Menon',
        motherName: 'Latha Menon',
        fatherPhone: '9876500101',
        motherPhone: '9876500102',
        alternateContactNumber: '9876500103',
        fatherOccupation: 'Engineer',
        motherOccupation: 'Doctor',
        residentialAddress: '12 Lake Road',
        previousSchoolName: 'Little Stars',
        enquirySource: 3,
        enquirySourceDetail: 'Friend of a parent',
        followUpDate: '2026-12-20',
        remarks: 'Wants the morning section',
        assignedStaffMemberId: anna.id,
      });
      expect(full).toMatchObject({
        studentLastName: 'Menon',
        fatherName: 'Ravi Menon',
        followUpDate: '2026-12-20',
        remarks: 'Wants the morning section',
        assignedStaff: { id: anna.id, name: 'Anna Rao' },
      });
      const read = await api('get', `/v1/admission-enquiries/${full.id}`, owner.token);
      expect(read.body.data).toMatchObject({ id: full.id, enquirySource: 3 });
    });

    it('writes an audit entry carrying the Institution', async () => {
      const one = await added();
      expect(await audit(one.id)).toEqual([
        expect.objectContaining({ action: 'admission_enquiry.created', institution_id: first }),
      ]);
    });

    it('is for the Owner and the Admin of that Institution: another Institution’s is 404, a teacher and the Super Admin are 403', async () => {
      expect((await add({}, firstAdmin.token)).status).toBe(201);
      expect(
        (await add({ institutionId: second, classId: otherClassId }, firstAdmin.token)).status,
      ).toBe(404);
      expect((await add({}, otherOwner.token)).status).toBe(404);
      expect((await add({}, annaToken)).status).toBe(403);
      expect((await add({}, admin)).status).toBe(403);
    });

    it('refuses what is not an enquiry (400), a class or staff member that is not the Institution’s, and a past follow-up date', async () => {
      const cases: [object, Record<string, string>][] = [
        [{ studentFirstName: '  ' }, { studentFirstName: 'REQUIRED' }],
        [{ studentFirstName: undefined }, { studentFirstName: 'REQUIRED' }],
        [{ classId: undefined }, { classId: 'REQUIRED' }],
        [{ studentPhone: undefined }, { studentPhone: 'REQUIRED' }],
        [
          { studentPhone: { countryCode: '91', number: '12' } },
          { 'studentPhone.number': 'INVALID_FORMAT' },
        ],
        [{ email: undefined }, { email: 'REQUIRED' }],
        [{ email: 'nope' }, { email: 'INVALID_FORMAT' }],
        [{ gender: 4 }, { gender: 'INVALID_CODE' }],
        [{ enquirySource: 10 }, { enquirySource: 'INVALID_CODE' }],
        [{ fatherPhone: '1' }, { fatherPhone: 'INVALID_FORMAT' }],
        [{ remarks: 'x'.repeat(2001) }, { remarks: 'TOO_LONG' }],
        [{ followUpDate: '2026-02-30' }, { followUpDate: 'INVALID_FORMAT' }],
        [{ status: 0 }, { status: 'FIELD_NOT_ALLOWED' }],
        [{ enquiryStatus: 5 }, { enquiryStatus: 'FIELD_NOT_ALLOWED' }],
        [{ classId: otherClassId }, { classId: 'INVALID_VALUE' }],
        [{ classId: missing }, { classId: 'INVALID_VALUE' }],
        [{ academicYearId: missing }, { academicYearId: 'INVALID_VALUE' }],
        [{ assignedStaffMemberId: missing }, { assignedStaffMemberId: 'INVALID_VALUE' }],
        [{ assignedStaffMemberId: secondTeacher.id }, { assignedStaffMemberId: 'INVALID_VALUE' }],
        [{ followUpDate: '2026-12-04' }, { followUpDate: 'OUT_OF_RANGE' }],
      ];
      for (const [fields, expected] of cases) {
        const res = await add(fields);
        expect([res.status, fieldsOf(res)]).toEqual([400, expected]);
      }
    });
  });

  describe('ADM-01 list and ADM-03 read', () => {
    it('lists a page at a time, newest first, with the filters of year, status and search', async () => {
      const aarav = await added({ studentFirstName: 'Aarav' });
      t.clock.advance(1000);
      const bela = await added({ studentFirstName: 'Bela', studentLastName: 'Nair' });
      t.clock.advance(1000);
      await added({
        studentFirstName: 'Chitra',
        studentPhone: { countryCode: '91', number: '9000000333' },
      });
      await follow(aarav.id, { version: 1, enquiryStatus: 4, followUpDate: '2026-12-12' });
      await follow(bela.id, { version: 1, enquiryStatus: 6 });
      expect(await names()).toEqual(['Chitra', 'Bela', 'Aarav']);
      expect(await names('?enquiryStatus=1')).toEqual(['Chitra']);
      expect(await names('?enquiryStatus=1&enquiryStatus=4')).toEqual(['Chitra', 'Aarav']);
      expect(await names('?q=nair')).toEqual(['Bela']);
      expect(await names('?q=ENQ/2026-27/0003')).toEqual(['Chitra']);
      expect(await names('?q=9000000333')).toEqual(['Chitra']);
      expect(await names(`?academicYearId=${year}`)).toEqual(['Chitra', 'Bela', 'Aarav']);
      expect(await names(`?academicYearId=${missing}`)).toEqual([]);
      expect(await names('?sort=name')).toEqual(['Aarav', 'Bela', 'Chitra']);
      expect(await names('?sort=followUpDate')).toEqual(['Aarav', 'Bela', 'Chitra']);
      const page = await list('?limit=2&page=2');
      expect(page.body.meta).toMatchObject({ page: 2, limit: 2, totalItems: 3, totalPages: 2 });
      expect((page.body.data as unknown as unknown[]).length).toBe(1);
    });

    it('shows an Admin their Institutions’ enquiries only, narrows to one Institution, and nothing of another Society', async () => {
      await added({ studentFirstName: 'First' });
      await added({ studentFirstName: 'Second', institutionId: second, classId: otherClassId });
      expect((await names('', firstAdmin.token)).toSorted()).toEqual(['First']);
      expect((await names('', owner.token)).toSorted()).toEqual(['First', 'Second']);
      expect(await names(`?institutionId=${second}`)).toEqual(['Second']);
      expect(
        (await api('get', `/v1/admission-enquiries?institutionId=${second}`, firstAdmin.token))
          .status,
      ).toBe(404);
      expect(await names('', otherOwner.token)).toEqual([]);
      expect((await api('get', '/v1/admission-enquiries', admin)).status).toBe(403);
    });

    it('shows a teacher only the enquiries assigned to them, one by one as well (404 for the rest)', async () => {
      const mine = await added({ studentFirstName: 'Mine', assignedStaffMemberId: anna.id });
      const bens = await added({ studentFirstName: 'Bens', assignedStaffMemberId: ben.id });
      const nobody = await added({ studentFirstName: 'Nobody' });
      expect(await names('', annaToken)).toEqual(['Mine']);
      expect(await names('', benToken)).toEqual(['Bens']);
      expect((await api('get', `/v1/admission-enquiries/${mine.id}`, annaToken)).status).toBe(200);
      for (const other of [bens, nobody]) {
        expect((await api('get', `/v1/admission-enquiries/${other.id}`, annaToken)).status).toBe(
          404,
        );
      }
      expect(
        (await api('get', `/v1/admission-enquiries/${mine.id}`, otherOwner.token)).status,
      ).toBe(404);
      expect((await api('get', `/v1/admission-enquiries/${missing}`, owner.token)).status).toBe(
        404,
      );
    });
  });

  describe('ADM-04 edit', () => {
    it('changes what is sent, keeps the rest, clears with null, counts a version and writes nothing for no change', async () => {
      const one = await added({ fatherName: 'Ravi', assignedStaffMemberId: anna.id });
      const edited = await edit(one.id, {
        version: 1,
        studentFirstName: 'Aarush',
        fatherName: null,
        assignedStaffMemberId: ben.id,
        email: 'New@Example.com',
      });
      expect(edited.status).toBe(200);
      expect(edited.body.data).toMatchObject({
        studentFirstName: 'Aarush',
        fatherName: null,
        email: 'new@example.com',
        assignedStaff: { id: ben.id },
        enquiryNo: one.enquiryNo,
        version: 2,
      });
      const same = await edit(one.id, { version: 2, studentFirstName: 'Aarush' });
      expect(same.body.data).toMatchObject({ version: 2, updatedAt: edited.body.data.updatedAt });
      expect((await audit(one.id)).map((row) => row.action)).toEqual([
        'admission_enquiry.created',
        'admission_enquiry.updated',
      ]);
    });

    it('moves the year, class and status under the rules of the follow-up', async () => {
      const one = await added({ followUpDate: '2026-12-20' });
      const closed = await edit(one.id, { version: 1, enquiryStatus: 7 });
      expect(closed.body.data).toMatchObject({ enquiryStatus: 7, followUpDate: null });
      const past = await edit(one.id, { version: 2, enquiryStatus: 2, followUpDate: '2026-12-01' });
      expect([past.status, fieldsOf(past)]).toEqual([400, { followUpDate: 'OUT_OF_RANGE' }]);
      const wrongClass = await edit(one.id, { version: 2, classId: otherClassId });
      expect([wrongClass.status, fieldsOf(wrongClass)]).toEqual([
        400,
        { classId: 'INVALID_VALUE' },
      ]);
    });

    it('refuses a stale version (409), nulls for what is never empty and unknown fields (400)', async () => {
      const one = await added();
      await edit(one.id, { version: 1, remarks: 'Called' });
      const stale = await edit(one.id, { version: 1, remarks: 'Again' });
      expect([stale.status, stale.body.code]).toEqual([409, 'VERSION_CONFLICT']);
      const cases: [object, Record<string, string>][] = [
        [{}, { version: 'REQUIRED' }],
        [{ version: 2, studentFirstName: null }, { studentFirstName: 'INVALID_TYPE' }],
        [{ version: 2, classId: null }, { classId: 'INVALID_FORMAT' }],
        [{ version: 2, enquiryStatus: null }, { enquiryStatus: 'INVALID_TYPE' }],
        [{ version: 2, enquiryStatus: 8 }, { enquiryStatus: 'INVALID_CODE' }],
        [{ version: 2, enquiryNo: 'X' }, { enquiryNo: 'FIELD_NOT_ALLOWED' }],
        [{ version: 2, institutionId: second }, { institutionId: 'FIELD_NOT_ALLOWED' }],
      ];
      for (const [fields, expected] of cases) {
        const res = await edit(one.id, fields);
        expect([res.status, fieldsOf(res)]).toEqual([400, expected]);
      }
    });

    it('is for an Admin of the Institution (another’s is 404) and not for a teacher, even for their own enquiry', async () => {
      const mine = await added({ assignedStaffMemberId: anna.id });
      expect((await edit(mine.id, { version: 1, remarks: 'x' }, firstAdmin.token)).status).toBe(
        200,
      );
      expect((await edit(mine.id, { version: 2, remarks: 'y' }, secondAdmin.token)).status).toBe(
        404,
      );
      expect((await edit(mine.id, { version: 2, remarks: 'y' }, annaToken)).status).toBe(403);
    });
  });

  describe('ADM-05 follow-up', () => {
    it('records status, date and remarks; the date is today or later while open, and Not interested and Closed clear it', async () => {
      const one = await added();
      const next = await follow(one.id, {
        version: 1,
        enquiryStatus: 2,
        followUpDate: TODAY,
        remarks: 'Spoke to the father',
      });
      expect(next.status).toBe(200);
      expect(next.body.data).toMatchObject({
        enquiryStatus: 2,
        followUpDate: TODAY,
        remarks: 'Spoke to the father',
        version: 2,
      });
      const past = await follow(one.id, {
        version: 2,
        enquiryStatus: 3,
        followUpDate: '2026-12-04',
      });
      expect([past.status, fieldsOf(past)]).toEqual([400, { followUpDate: 'OUT_OF_RANGE' }]);
      const kept = await follow(one.id, { version: 2, enquiryStatus: 4 });
      expect(kept.body.data).toMatchObject({ enquiryStatus: 4, followUpDate: TODAY });
      const admittedNow = await follow(one.id, { version: 3, enquiryStatus: 5 });
      expect(admittedNow.body.data).toMatchObject({ enquiryStatus: 5, canConvert: true });
      for (const status of [6, 7]) {
        const other = await added();
        await follow(other.id, { version: 1, enquiryStatus: 2, followUpDate: '2026-12-20' });
        const ended = await follow(other.id, {
          version: 2,
          enquiryStatus: status,
          followUpDate: '2026-12-30',
          remarks: null,
        });
        expect(ended.body.data).toMatchObject({
          enquiryStatus: status,
          followUpDate: null,
          remarks: null,
        });
      }
    });

    it('writes nothing for a follow-up that changes nothing, and refuses a stale version and a bad body', async () => {
      const one = await added({ followUpDate: '2026-12-20' });
      const same = await follow(one.id, {
        version: 1,
        enquiryStatus: 1,
        followUpDate: '2026-12-20',
      });
      expect(same.body.data).toMatchObject({ version: 1 });
      await follow(one.id, { version: 1, enquiryStatus: 2 });
      const stale = await follow(one.id, { version: 1, enquiryStatus: 3 });
      expect([stale.status, stale.body.code]).toEqual([409, 'VERSION_CONFLICT']);
      const cases: [object, Record<string, string>][] = [
        [{ version: 2 }, { enquiryStatus: 'REQUIRED' }],
        [{ version: 2, enquiryStatus: 8 }, { enquiryStatus: 'INVALID_CODE' }],
        [{ enquiryStatus: 2 }, { version: 'REQUIRED' }],
        [
          { version: 2, enquiryStatus: 2, followUpDate: 'soon' },
          { followUpDate: 'INVALID_FORMAT' },
        ],
        [{ version: 2, enquiryStatus: 2, fatherName: 'x' }, { fatherName: 'FIELD_NOT_ALLOWED' }],
      ];
      for (const [fields, expected] of cases) {
        const res = await follow(one.id, fields);
        expect([res.status, fieldsOf(res)]).toEqual([400, expected]);
      }
    });

    it('lets a teacher record it on an enquiry assigned to them and on no other (404)', async () => {
      const mine = await added({ assignedStaffMemberId: anna.id });
      const bens = await added({ assignedStaffMemberId: ben.id });
      const done = await follow(
        mine.id,
        { version: 1, enquiryStatus: 3, followUpDate: '2026-12-18' },
        annaToken,
      );
      expect([done.status, done.body.data.enquiryStatus]).toEqual([200, 3]);
      expect((await follow(bens.id, { version: 1, enquiryStatus: 3 }, annaToken)).status).toBe(404);
      expect(
        (await follow(bens.id, { version: 1, enquiryStatus: 3 }, secondAdmin.token)).status,
      ).toBe(404);
      expect((await follow(bens.id, { version: 1, enquiryStatus: 3 }, admin)).status).toBe(403);
      expect((await audit(mine.id)).map((row) => row.action)).toContain(
        'admission_enquiry.follow_up',
      );
    });
  });

  describe('ADM-06 remove', () => {
    it('deactivates an enquiry and answers its ID, a second remove is 404 and the list no longer has it', async () => {
      const one = await added();
      const res = await api('delete', `/v1/admission-enquiries/${one.id}`, owner.token);
      expect([res.status, res.body.data]).toEqual([200, { id: one.id, status: 0 }]);
      expect((await api('delete', `/v1/admission-enquiries/${one.id}`, owner.token)).status).toBe(
        404,
      );
      expect((await api('get', `/v1/admission-enquiries/${one.id}`, owner.token)).status).toBe(404);
      expect(await names()).toEqual([]);
      expect((await audit(one.id)).map((row) => row.action)).toContain(
        'admission_enquiry.deactivated',
      );
    });

    it('is for the Owner and the Admin of the Institution only', async () => {
      const one = await added({ assignedStaffMemberId: anna.id });
      expect((await api('delete', `/v1/admission-enquiries/${one.id}`, annaToken)).status).toBe(
        403,
      );
      expect(
        (await api('delete', `/v1/admission-enquiries/${one.id}`, secondAdmin.token)).status,
      ).toBe(404);
      expect(
        (await api('delete', `/v1/admission-enquiries/${one.id}`, firstAdmin.token)).status,
      ).toBe(200);
    });
  });

  describe('ADM-07 and STU-02 convert to a student', () => {
    it('answers 422 ENQUIRY_NOT_ADMITTED until Admitted, then the Add Student form filled from the enquiry', async () => {
      const one = await added({
        studentLastName: 'Menon',
        gender: 2,
        dateOfBirth: '2020-05-04',
        fatherName: 'Ravi Menon',
        motherName: 'Latha Menon',
        fatherPhone: '9876500101',
        motherPhone: '9876500102',
        residentialAddress: '12 Lake Road',
      });
      const early = await draftOf(one.id);
      expect([early.status, early.body.code]).toEqual([422, 'ENQUIRY_NOT_ADMITTED']);
      await follow(one.id, { version: 1, enquiryStatus: 5 });
      const draft = await draftOf(one.id);
      expect(draft.status).toBe(200);
      expect(draft.body.data).toEqual({
        fromEnquiryId: one.id,
        institutionId: first,
        firstName: 'Aarav',
        lastName: 'Menon',
        gender: 2,
        dateOfBirth: '2020-05-04',
        mobile: { countryCode: '91', number: '9876500100' },
        contactEmail: 'aarav.parent@example.com',
        address: { line1: '12 Lake Road' },
        enrolment: { academicYearId: year, classId, sectionId: null, rollNumber: null },
        guardians: [
          {
            firstName: 'Ravi Menon',
            lastName: null,
            relation: 1,
            phone: { countryCode: '91', number: '9876500101' },
            email: 'aarav.parent@example.com',
            occupation: null,
            isPrimary: true,
            isEmergencyContact: true,
          },
          {
            firstName: 'Latha Menon',
            lastName: null,
            relation: 2,
            phone: { countryCode: '91', number: '9876500102' },
            email: null,
            occupation: null,
            isPrimary: false,
            isEmergencyContact: false,
          },
        ],
      });
    });

    it('is for the Owner and the Admin of the Institution (another’s is 404), not a teacher', async () => {
      const one = await admitted({ assignedStaffMemberId: anna.id });
      expect((await draftOf(one.id, firstAdmin.token)).status).toBe(200);
      expect((await draftOf(one.id, secondAdmin.token)).status).toBe(404);
      expect((await draftOf(one.id, annaToken)).status).toBe(403);
    });

    it('links the new student to the admitted enquiry in the same transaction, and a second student from it is 409 ENQUIRY_ALREADY_CONVERTED', async () => {
      const one = await admitted();
      const made = await makeStudent(one.id);
      expect(made.status).toBe(201);
      const read = await api('get', `/v1/admission-enquiries/${one.id}`, owner.token);
      expect(read.body.data).toMatchObject({
        convertedStudentId: made.body.data.id,
        canConvert: false,
        enquiryStatus: 5,
      });
      expect(read.body.data.convertedAt).not.toBeNull();
      const again = await makeStudent(one.id, { admissionNo: 'ADM-2' });
      expect([again.status, again.body.code]).toEqual([409, 'ENQUIRY_ALREADY_CONVERTED']);
      expect((await draftOf(one.id)).status).toBe(409);
      expect((await audit(one.id)).map((row) => row.action)).toContain(
        'admission_enquiry.converted',
      );
    });

    it('refuses an enquiry that is not Admitted (422), another Institution’s or a missing one (404), and makes no student', async () => {
      const open = await added();
      const early = await makeStudent(open.id);
      expect([early.status, early.body.code]).toEqual([422, 'ENQUIRY_NOT_ADMITTED']);
      const missingOne = await makeStudent(missing);
      expect(missingOne.status).toBe(404);
      const elsewhere = await added(
        { institutionId: second, classId: otherClassId },
        secondAdmin.token,
      );
      await follow(elsewhere.id, { version: 1, enquiryStatus: 5 }, secondAdmin.token);
      expect((await makeStudent(elsewhere.id)).status).toBe(404);
      const students = await database.transaction(asRole(2, [first, second]), (tx) =>
        sql`select 1 from students where society_id = ${societyA}`.execute(tx),
      );
      expect(students.rows).toEqual([]);
    });

    it('keeps the enquiry open when the student cannot be added, so it can be converted again', async () => {
      const one = await admitted();
      expect((await makeStudent(undefined, { admissionNo: 'ADM-1' })).status).toBe(201);
      const refused = await makeStudent(one.id, { admissionNo: 'ADM-1' });
      expect([refused.status, refused.body.code]).toEqual([409, 'ADMISSION_NO_TAKEN']);
      const read = await api('get', `/v1/admission-enquiries/${one.id}`, owner.token);
      expect(read.body.data).toMatchObject({ convertedStudentId: null, canConvert: true });
      expect((await makeStudent(one.id, { admissionNo: 'ADM-3' })).status).toBe(201);
    });

    it('gives one 201 and one 409 for two conversions at once', async () => {
      const one = await admitted();
      const results = await Promise.all([
        makeStudent(one.id, { admissionNo: 'A-1' }),
        makeStudent(one.id, { admissionNo: 'A-2' }),
      ]);
      expect(results.map((r) => r.status).toSorted()).toEqual([201, 409]);
      const students = await database.transaction(asRole(2, [first]), (tx) =>
        sql`select 1 from students where society_id = ${societyA}`.execute(tx),
      );
      expect(students.rows).toHaveLength(1);
    });

    it('settles a converted enquiry: it is not edited, followed up or removed (409), and a bad fromEnquiryId is 400', async () => {
      const one = await admitted();
      expect((await makeStudent(one.id)).status).toBe(201);
      const version = (await api('get', `/v1/admission-enquiries/${one.id}`, owner.token)).body.data
        .version;
      for (const res of [
        await edit(one.id, { version, remarks: 'x' }),
        await follow(one.id, { version, enquiryStatus: 7 }),
        await api('delete', `/v1/admission-enquiries/${one.id}`, owner.token),
      ]) {
        expect([res.status, res.body.code]).toEqual([409, 'ENQUIRY_ALREADY_CONVERTED']);
      }
      const bad = await makeStudent('not-an-id');
      expect([bad.status, fieldsOf(bad)]).toEqual([400, { fromEnquiryId: 'INVALID_FORMAT' }]);
    });
  });

  describe('in the database', () => {
    it('lets only an Owner or an Admin of the Institution add one, even past the service', async () => {
      await expect(insertEnquiry(asRole(2, [first, second]), first)).resolves.toBeDefined();
      await expect(insertEnquiry(asRole(3, [first]), first)).resolves.toBeDefined();
      for (const [role, institutions, target] of [
        [3, [first], second],
        [4, [first], first],
        [1, [], first],
        [5, [], first],
      ] as const) {
        await expect(insertEnquiry(asRole(role, [...institutions]), target)).rejects.toThrow(
          /row-level security|violates|null value/,
        );
      }
    });

    it('shows a teacher only what is assigned to their own staff record, an Admin their Institutions’, and never lets the app role delete one', async () => {
      const mine = await added({ studentFirstName: 'Mine', assignedStaffMemberId: anna.id });
      await added({ studentFirstName: 'Other', assignedStaffMemberId: ben.id });
      await added(
        { studentFirstName: 'Elsewhere', institutionId: second, classId: otherClassId },
        secondAdmin.token,
      );
      const titles = (tenant: object) =>
        database.transaction(tenant, async (tx) =>
          (
            await sql<{
              student_first_name: string;
            }>`select student_first_name from admission_enquiries order by 1`.execute(tx)
          ).rows.map((r) => r.student_first_name),
        );
      expect(await titles(asRole(TEACHER, [first], anna.person.id))).toEqual(['Mine']);
      expect(await titles(asRole(TEACHER, [first], ben.person.id))).toEqual(['Other']);
      expect(await titles(asRole(TEACHER, [first], newId()))).toEqual([]);
      expect(await titles(asRole(3, [first]))).toEqual(['Mine', 'Other']);
      expect(await titles(asRole(2, [first, second]))).toEqual(['Elsewhere', 'Mine', 'Other']);
      expect(await titles({ ...asRole(2, [first]), societyId: missing })).toEqual([]);
      expect(await titles({ personId: newId(), roleCode: 5, childIds: [newId()] })).toEqual([]);
      await expect(
        database.transaction(asRole(2, [first]), (tx) =>
          sql`delete from admission_enquiries where id = ${mine.id}`.execute(tx),
        ),
      ).rejects.toThrow(/permission denied/);
    });

    it('lets a teacher change only an enquiry assigned to them, and keeps a converted student tied to an Admitted status', async () => {
      const mine = await added({ assignedStaffMemberId: anna.id });
      const bens = await added({ assignedStaffMemberId: ben.id });
      const change = (id: string) =>
        database.transaction(
          asRole(TEACHER, [first], anna.person.id),
          async (tx) =>
            (await sql`update admission_enquiries set remarks = 'x' where id = ${id}`.execute(tx))
              .numAffectedRows,
        );
      expect(await change(mine.id)).toBe(1n);
      expect(await change(bens.id)).toBe(0n);
      // A teacher cannot hand their own enquiry to a colleague: the new row must still be theirs.
      await expect(
        database.transaction(asRole(TEACHER, [first], anna.person.id), (tx) =>
          sql`update admission_enquiries set assigned_staff_member_id = ${ben.id} where id = ${mine.id}`.execute(
            tx,
          ),
        ),
      ).rejects.toThrow(/row-level security/);
      await expect(
        database.transaction(asRole(2, [first]), (tx) =>
          sql`update admission_enquiries set converted_student_id = ${newId()}, converted_at = now() where id = ${mine.id}`.execute(
            tx,
          ),
        ),
      ).rejects.toThrow();
    });
  });

  describe('the follow-up reminder', () => {
    it('tells the assigned staff member of an open enquiry on its follow-up date, once, opening the enquiry', async () => {
      const due = await added({
        studentFirstName: 'Due',
        followUpDate: TODAY,
        assignedStaffMemberId: anna.id,
      });
      await added({
        studentFirstName: 'Later',
        followUpDate: '2026-12-06',
        assignedStaffMemberId: anna.id,
      });
      await added({ studentFirstName: 'Nobody', followUpDate: TODAY });
      const closed = await added({
        studentFirstName: 'Closed',
        followUpDate: TODAY,
        assignedStaffMemberId: anna.id,
      });
      await follow(closed.id, { version: 1, enquiryStatus: 7 });
      const bens = await added({
        studentFirstName: 'Ben’s',
        followUpDate: TODAY,
        assignedStaffMemberId: ben.id,
      });
      expect(await sweepAndWrite()).toBe(1);
      expect(await inbox(annaToken)).toEqual([
        expect.objectContaining({
          title: 'Admission follow-up today',
          body: 'Follow up on the admission enquiry for Due.',
          category: 6,
          target: expect.objectContaining({ type: 8, id: due.id }),
        }),
      ]);
      expect(await inbox(benToken)).toEqual([
        expect.objectContaining({
          body: 'Follow up on the admission enquiry for Ben’s.',
          target: expect.objectContaining({ id: bens.id }),
        }),
      ]);
      // The same day again writes nothing twice.
      await sweepAndWrite();
      expect(await inbox(annaToken)).toHaveLength(1);
    });

    it('writes no notice for a deactivated staff member', async () => {
      await added({ followUpDate: TODAY, assignedStaffMemberId: anna.id });
      expect((await api('delete', `/v1/staff/${anna.id}`, owner.token)).status).toBe(200);
      // The Institution still has an assigned enquiry due, so its job is queued; the job finds no one to tell.
      expect(await sweepAndWrite()).toBe(1);
      const notices = await database.transaction(
        asRole(2, [first], anna.person.id),
        async (tx) =>
          (await sql<{ n: string }>`select count(*) as n from inbox_items`.execute(tx)).rows[0]!.n,
      );
      expect(Number(notices)).toBe(0);
    });

    it('queues nothing for an Institution whose only due enquiry has no one assigned', async () => {
      await added({ followUpDate: TODAY, institutionId: second, classId: otherClassId });
      expect(await sweepAndWrite()).toBe(0);
    });

    it('does not remind an Admitted or closed enquiry, even one that kept its follow-up date', async () => {
      const kept = await admitted({ followUpDate: TODAY, assignedStaffMemberId: anna.id });
      const lost = await added({ followUpDate: TODAY, assignedStaffMemberId: anna.id });
      await follow(lost.id, { version: lost.version, enquiryStatus: 6 });
      await database.transaction(asRole(2, [first]), (tx) =>
        sql`update admission_enquiries set follow_up_date = ${TODAY} where id in (${kept.id}, ${lost.id})`.execute(
          tx,
        ),
      );
      // One open enquiry is due too, so the job runs and must leave the other two out.
      const open = await added({
        studentFirstName: 'Open',
        followUpDate: TODAY,
        assignedStaffMemberId: anna.id,
      });
      expect(await sweepAndWrite()).toBe(1);
      expect(await inbox(annaToken)).toEqual([
        expect.objectContaining({ target: expect.objectContaining({ id: open.id }) }),
      ]);
    });

    it('tells the staff member again when the same enquiry is moved to a later day', async () => {
      const one = await added({ followUpDate: TODAY, assignedStaffMemberId: anna.id });
      expect(await sweepAndWrite()).toBe(1);
      const moved = await follow(one.id, {
        version: 1,
        enquiryStatus: 2,
        followUpDate: '2026-12-06',
      });
      expect(moved.status).toBe(200);
      t.clock.set('2026-12-06T05:00:00.000Z');
      expect(await sweepAndWrite()).toBe(1);
      t.clock.set(`${TODAY}T05:00:00.000Z`);
      expect(await inbox(annaToken)).toHaveLength(2);
    });

    it('queues nothing on a day with no follow-up, and tells the next day’s enquiries on that day', async () => {
      await added({ followUpDate: '2026-12-06', assignedStaffMemberId: anna.id });
      expect(await sweepAndWrite()).toBe(0);
      expect(await inbox(annaToken)).toEqual([]);
      t.clock.set('2026-12-06T05:00:00.000Z');
      expect(await sweepAndWrite()).toBe(1);
      t.clock.set(`${TODAY}T05:00:00.000Z`);
      expect(await inbox(annaToken)).toHaveLength(1);
    });
  });
});
