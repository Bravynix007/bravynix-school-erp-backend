import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { JobRunner } from '../../src/platform/jobs/index.js';
import { PushSender } from '../../src/platform/notifications/index.js';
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
  type StudentPlace,
} from '../support/school-kit.js';
import { signInMobile } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');

const mail = () => `${Math.random().toString(36).slice(2)}@parent.test`;
const guardian = (email: string) => ({
  firstName: 'Ravi',
  relation: 1,
  phone: { countryCode: '91', number: '9845012345' },
  email,
  isPrimary: true,
  isEmergencyContact: true,
});

interface Item {
  title: string;
  body: string;
  tab: number;
  category: number;
  senderDisplayName: string | null;
  studentId: string | null;
  target: { type: number; id: string; date: string | null } | null;
}

const ALL = 1;
const TEACHERS = 2;
const STUDENTS = 3;
const SECTION = 4;
const STUDENT = 5;
const STAFF_MEMBER = 6;

/**
 * ANN-01 and ANN-02 (API design 10.23, PRD 7.17): who may send what to whom, who is told, and that a retry tells no
 * one twice.
 */
describe('announcements', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let runner: JobRunner;
  let sender: PushSender;
  let societyId: string;

  let owner: SignedInPerson;
  let firstAdmin: SignedInPerson;
  let secondAdmin: SignedInPerson;
  let otherOwner: SignedInPerson;
  let first: string;
  let second: string;
  let sectionNine: string;
  let sectionTen: string;
  let secondStaff: SchoolStaff;
  let colleague: SchoolStaff;
  let meeraStaff: SchoolStaff;
  const students: Record<'ten' | 'nine' | 'second' | 'both' | 'bothSecond', string> = {
    ten: '',
    nine: '',
    second: '',
    both: '',
    bothSecond: '',
  };
  const parents: Record<'ten' | 'nine' | 'second' | 'both', string> = {
    ten: '',
    nine: '',
    second: '',
    both: '',
  };
  const tokens: Record<string, string> = {};

  const drain = async () => {
    while (await runner.runNext()) {
      // the worker drains the queue
    }
  };
  const send = (fields: object, token = owner.token, key: string | null = randomUUID()) => {
    let req = request(t.app.getHttpServer())
      .post('/v1/announcements')
      .set('Authorization', `Bearer ${token}`);
    if (key !== null) req = req.set('Idempotency-Key', key);
    return req
      .send({ audienceType: ALL, title: 'Holiday on Monday', body: 'School is shut.', ...fields })
      .then((res) => ({
        status: res.status,
        body: res.body as {
          code: string;
          data: { id: string; recipientCount: number };
          errors?: { field: string; code: string }[];
        },
        headers: res.headers,
      }));
  };
  const sent = async (fields: object, token = owner.token) => {
    const res = await send(fields, token);
    expect({ status: res.status, body: res.body }).toMatchObject({ status: 202 });
    await drain();
    return res.body.data;
  };
  const inbox = async (token: string) => {
    const tabs = await Promise.all(
      [1, 2, 3, 4].map((tab) =>
        api('get', `/v1/notifications?tab=${tab.toString()}&limit=100`, token),
      ),
    );
    expect(tabs.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    return tabs.flatMap((r) => r.body.data as unknown as Item[]);
  };
  const mine = async (token: string, title = 'Holiday on Monday') =>
    (await inbox(token)).filter((item) => item.title === title);
  /** Who has a notice with this title in their inbox. */
  const reached = async (title = 'Holiday on Monday') => {
    const names: string[] = [];
    for (const [name, token] of Object.entries(tokens)) {
      if ((await mine(token, title)).length > 0) names.push(name);
    }
    return names.toSorted();
  };
  /** Blocks a section of an Institution as the platform does; the answer lifts it. */
  const blockSection = async (
    section: 'owners' | 'staff' | 'students',
    institutionId: string | null = first,
  ) => {
    const admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const blocked = await api('post', '/v1/platform/access-blocks', admin, {
      section,
      societyId,
      ...(section === 'owners' || institutionId === null ? {} : { institutionId }),
      reason: 'Dues',
    });
    succeeded(blocked, 201, `block ${section}`);
    const id = (blocked.body.data as { id: string }).id;
    return async () =>
      succeeded(await api('delete', `/v1/platform/access-blocks/${id}`, admin), 200, 'lift');
  };
  const rows = () =>
    database.transaction(
      { personId: owner.person, roleCode: 2, societyId, institutionIds: [first, second] },
      async (tx) =>
        (
          await sql<{
            institution_id: string | null;
            audience_type: number;
            recipient_count: number;
            sender_display_name: string;
            sender_role_code: number;
          }>`select institution_id, audience_type, recipient_count, sender_display_name, sender_role_code
             from announcements order by created_at`.execute(tx)
        ).rows,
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
    runner = t.app.get(JobRunner);
    sender = t.app.get(PushSender, { strict: false });
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    // The inbox is partitioned by month and a fresh database has the partitions from now on, so a notice is dated now.
    t.clock.set(new Date());
    vi.spyOn(sender, 'send').mockImplementation((messages) =>
      Promise.resolve(messages.map(() => 'sent' as const)),
    );
    await clearLoginState(ownerDb);
    const admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    const predefined = await kit.masters(admin, 'predefined-classes');
    const sectionCodes = await kit.masters(admin, 'predefined-sections');
    societyId = await kit.society(admin);
    owner = await fixtures.owner(societyId);
    first = await kit.institution(owner.token, categoryId);
    second = await kit.institution(owner.token, categoryId);
    firstAdmin = await fixtures.institutionAdmin(societyId, [first]);
    secondAdmin = await fixtures.institutionAdmin(societyId, [second]);
    otherOwner = await fixtures.owner(await kit.society(admin));

    const firstYear = await kit.year(owner.token, first);
    const placeIn = async (
      institutionId: string,
      code: string,
      year: string,
    ): Promise<[StudentPlace, string]> => {
      const classId = await kit.klass(
        owner.token,
        institutionId,
        predefined.find((c) => c.code === code)!.id,
      );
      const sectionId = await kit.section(
        owner.token,
        classId,
        sectionCodes.find((c) => c.code === 'A')!.id,
      );
      return [{ academicYearId: year, classId, sectionId }, sectionId];
    };
    const [placeTen, ten] = await placeIn(first, 'C10', firstYear);
    const [placeNine, nine] = await placeIn(first, 'C09', firstYear);
    const [placeSecond] = await placeIn(second, 'C09', await kit.year(owner.token, second));
    sectionTen = ten;
    sectionNine = nine;
    for (const key of ['ten', 'nine', 'second', 'both'] as const) parents[key] = mail();
    const student = async (
      place: StudentPlace,
      institutionId: string,
      email: string,
      name: string,
    ) =>
      (
        await kit.student(owner.token, institutionId, place, {
          firstName: name,
          guardians: [guardian(email)],
        })
      ).id;
    students.ten = await student(placeTen, first, parents.ten, 'Ten');
    students.nine = await student(placeNine, first, parents.nine, 'Nine');
    students.second = await student(placeSecond, second, parents.second, 'Second');
    students.both = await student(placeNine, first, parents.both, 'Both');
    students.bothSecond = await student(placeSecond, second, parents.both, 'BothSecond');

    const meera = await kit.staff(owner.token, first, categoryId, { firstName: 'Meera' });
    meeraStaff = meera;
    colleague = await kit.staff(owner.token, first, categoryId, { firstName: 'Dev' });
    secondStaff = await kit.staff(owner.token, second, categoryId, { firstName: 'Sia' });
    succeeded(
      await api('put', `/v1/staff/${meera.id}/class-teacher`, owner.token, {
        academicYearId: firstYear,
        sectionId: sectionNine,
      }),
      200,
      'Meera leads 9A',
    );
    tokens.teacher = await kit.actingAs(meera.person.email, 4, societyId);
    tokens.colleague = await kit.actingAs(colleague.person.email, 4, societyId);
    tokens.secondTeacher = await kit.actingAs(secondStaff.person.email, 4, societyId);
    tokens.firstAdmin = firstAdmin.token;
    tokens.secondAdmin = secondAdmin.token;
    tokens.owner = owner.token;
    tokens.otherOwner = otherOwner.token;
    for (const [key, email] of Object.entries(parents)) {
      tokens[`parent-${key}`] = (await signInMobile(t, email)).accessToken;
    }
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('an Owner or an Admin to a group', () => {
    it('tells everyone of an Institution: its Admin, teachers and parents, and no one else, not the sender', async () => {
      const result = await sent({ institutionId: first });
      expect(await reached()).toEqual([
        'colleague',
        'firstAdmin',
        'parent-both',
        'parent-nine',
        'parent-ten',
        'teacher',
      ]);
      expect(result.recipientCount).toBe(6);
      const [item] = await mine(tokens.teacher!);
      expect(item).toMatchObject({
        body: 'School is shut.',
        tab: 2,
        category: 8,
        studentId: null,
        target: { type: 12, id: result.id },
      });
      expect(item?.senderDisplayName).toBeTruthy();
      expect(await rows()).toEqual([
        expect.objectContaining({
          institution_id: first,
          audience_type: ALL,
          recipient_count: 6,
          sender_role_code: 2,
        }),
      ]);
    });

    it('answers 202 SENDING and tells the teachers alone, or the students’ parents alone, in the tab of the group', async () => {
      const res = await send({ audienceType: TEACHERS, institutionId: first });
      expect(res.status).toBe(202);
      expect(res.body.code).toBe('SENDING');
      await drain();
      expect(await reached()).toEqual(['colleague', 'teacher']);
      expect((await mine(tokens.teacher!))[0]?.tab).toBe(3);

      await sent({ audienceType: STUDENTS, institutionId: first, title: 'For parents' });
      expect(await reached('For parents')).toEqual(['parent-both', 'parent-nine', 'parent-ten']);
      expect((await mine(tokens['parent-ten']!, 'For parents'))[0]?.tab).toBe(4);
    });

    it('tells every Institution of the Society when an Owner names none, a parent of two once for each', async () => {
      await sent({ institutionId: null });
      expect(await reached()).toEqual([
        'colleague',
        'firstAdmin',
        'parent-both',
        'parent-nine',
        'parent-second',
        'parent-ten',
        'secondAdmin',
        'secondTeacher',
        'teacher',
      ]);
      expect(await mine(tokens['parent-both']!)).toHaveLength(2);
      expect(await mine(tokens['parent-ten']!)).toHaveLength(1);
      expect((await rows())[0]).toMatchObject({ institution_id: null });
    });

    it('lets an Admin send to their own Institution only, and asks which one', async () => {
      expect((await send({ institutionId: first }, firstAdmin.token)).status).toBe(202);
      expect((await send({ institutionId: second }, firstAdmin.token)).status).toBe(404);
      const none = await send({}, firstAdmin.token);
      expect(none.status).toBe(400);
      expect(none.body.errors).toEqual([
        expect.objectContaining({ field: 'institutionId', code: 'REQUIRED' }),
      ]);
      expect((await send({ institutionId: first }, otherOwner.token)).status).toBe(404);
      await drain();
      expect(await reached()).toEqual(
        ['colleague', 'owner', 'parent-both', 'parent-nine', 'parent-ten', 'teacher'].toSorted(),
      );
    });
  });

  describe('one person, one student, one section', () => {
    it('tells the guardians of one student, with the child, and nobody else', async () => {
      await sent({ audienceType: STUDENT, targetStudentId: students.ten });
      expect(await reached()).toEqual(['parent-ten']);
      const [item] = await mine(tokens['parent-ten']!);
      expect(item).toMatchObject({ tab: 1, studentId: students.ten });
    });

    it('tells one staff member, and is 404 for one the caller does not reach', async () => {
      await sent({ audienceType: STAFF_MEMBER, targetStaffMemberId: colleague.id });
      expect(await reached()).toEqual(['colleague']);
      expect(
        (
          await send(
            { audienceType: STAFF_MEMBER, targetStaffMemberId: secondStaff.id },
            firstAdmin.token,
          )
        ).status,
      ).toBe(404);
      expect(
        (await send({ audienceType: STUDENT, targetStudentId: students.second }, firstAdmin.token))
          .status,
      ).toBe(404);
    });

    it('is 404 for a student who has left and for a staff member who is gone', async () => {
      succeeded(
        await api('delete', `/v1/students/${students.ten}?reason=1`, owner.token),
        200,
        'student left',
      );
      const left = await send({ audienceType: STUDENT, targetStudentId: students.ten });
      expect(left.status).toBe(404);
      succeeded(await api('delete', `/v1/staff/${colleague.id}`, owner.token), 200, 'staff gone');
      const gone = await send({ audienceType: STAFF_MEMBER, targetStaffMemberId: colleague.id });
      expect(gone.status).toBe(404);
    });

    it('wants the target the type needs and no other', async () => {
      const missing = await send({ audienceType: SECTION });
      expect(missing.status).toBe(403);
      const noTarget = await send({ audienceType: STUDENT });
      expect(noTarget.status).toBe(400);
      expect(noTarget.body.errors).toEqual([
        expect.objectContaining({ field: 'targetStudentId', code: 'REQUIRED' }),
      ]);
      const surplus = await send({
        audienceType: ALL,
        institutionId: first,
        targetStudentId: students.ten,
      });
      expect(surplus.status).toBe(400);
      expect(surplus.body.errors).toEqual([
        expect.objectContaining({ field: 'targetStudentId', code: 'FIELD_NOT_ALLOWED' }),
      ]);
      const wrongInstitution = await send({
        audienceType: STUDENT,
        targetStudentId: students.ten,
        institutionId: second,
      });
      expect(wrongInstitution.status).toBe(400);
    });
  });

  describe('people whose access is blocked', () => {
    it('skips a student blocked one by one, and a section of students, and tells them again once lifted', async () => {
      expect((await sent({ institutionId: first, audienceType: STUDENTS })).recipientCount).toBe(3);
      succeeded(await api('post', `/v1/students/${students.ten}/block`, owner.token), 200, 'block');
      expect((await sent({ institutionId: first, audienceType: STUDENTS })).recipientCount).toBe(2);
      succeeded(
        await api('post', `/v1/students/${students.ten}/unblock`, owner.token),
        200,
        'unblock',
      );
      const lift = await blockSection('students');
      expect((await sent({ institutionId: first, audienceType: STUDENTS })).recipientCount).toBe(0);
      // Everyone else of the Institution is still told: its Admin and the two teachers.
      expect((await sent({ institutionId: first })).recipientCount).toBe(3);
      await lift();
      expect((await sent({ institutionId: first, audienceType: STUDENTS })).recipientCount).toBe(3);
    });

    it('skips a staff member blocked one by one, and the staff section with its Admin, and not the parents', async () => {
      expect((await sent({ institutionId: first, audienceType: TEACHERS })).recipientCount).toBe(2);
      succeeded(await api('post', `/v1/staff/${colleague.id}/block`, owner.token), 200, 'block');
      expect((await sent({ institutionId: first, audienceType: TEACHERS })).recipientCount).toBe(1);
      succeeded(
        await api('post', `/v1/staff/${colleague.id}/unblock`, owner.token),
        200,
        'unblock',
      );
      const lift = await blockSection('staff');
      expect((await sent({ institutionId: first, audienceType: TEACHERS })).recipientCount).toBe(0);
      // Only the three parents are left when the staff section, Admin included, is blocked.
      expect((await sent({ institutionId: first })).recipientCount).toBe(3);
      await lift();
      expect((await sent({ institutionId: first })).recipientCount).toBe(6);
    });

    it('tells nobody when the one student or staff member named is blocked, and the guardians of a section but not the blocked one’s', async () => {
      succeeded(
        await api('post', `/v1/students/${students.nine}/block`, owner.token),
        200,
        'block',
      );
      // Section nine holds the students nine and both; the teacher who leads it reaches the parent of the one not blocked.
      expect(
        (await sent({ audienceType: SECTION, targetSectionId: sectionNine }, tokens.teacher!))
          .recipientCount,
      ).toBe(1);
      succeeded(await api('post', `/v1/students/${students.ten}/block`, owner.token), 200, 'block');
      expect(
        (await sent({ audienceType: STUDENT, targetStudentId: students.ten })).recipientCount,
      ).toBe(0);
      succeeded(await api('post', `/v1/staff/${colleague.id}/block`, owner.token), 200, 'block');
      expect(
        (await sent({ audienceType: STAFF_MEMBER, targetStaffMemberId: colleague.id }))
          .recipientCount,
      ).toBe(0);
    });
    it('skips a named student and a whole section while the students section is blocked, and a named staff member while the staff section is', async () => {
      const liftStudents = await blockSection('students');
      expect(
        (await sent({ audienceType: STUDENT, targetStudentId: students.ten })).recipientCount,
      ).toBe(0);
      expect(
        (await sent({ audienceType: SECTION, targetSectionId: sectionNine }, tokens.teacher!))
          .recipientCount,
      ).toBe(0);
      await liftStudents();
      expect(
        (await sent({ audienceType: STUDENT, targetStudentId: students.ten })).recipientCount,
      ).toBe(1);
      const liftStaff = await blockSection('staff');
      expect(
        (await sent({ audienceType: STAFF_MEMBER, targetStaffMemberId: colleague.id }))
          .recipientCount,
      ).toBe(0);
      await liftStaff();
      expect(
        (await sent({ audienceType: STAFF_MEMBER, targetStaffMemberId: colleague.id }))
          .recipientCount,
      ).toBe(1);
    });

    it('is stopped only by the block of its own Institution', async () => {
      const lift = await blockSection('students', second);
      expect((await sent({ institutionId: first, audienceType: STUDENTS })).recipientCount).toBe(3);
      await lift();
      const liftStaff = await blockSection('staff', second);
      expect((await sent({ institutionId: first, audienceType: TEACHERS })).recipientCount).toBe(2);
      await liftStaff();
    });

    it('skips an Institution Admin whose own staff record is blocked, even though the Admin section is not', async () => {
      await sql`insert into role_assignments (user_id, role_code, society_id, institution_id, staff_member_id)
        values (${colleague.person.id}, 3, ${societyId}, ${first}, ${colleague.id})`.execute(
        ownerDb,
      );
      succeeded(await api('post', `/v1/staff/${colleague.id}/block`, owner.token), 200, 'block');
      // The Admin who is also a teacher is blocked as a person: the others are told, they are not.
      expect((await sent({ institutionId: first })).recipientCount).toBe(5);
      const told = await sql<{ n: number }>`select count(*)::int as n from inbox_items
        where user_id = ${colleague.person.id}`.execute(ownerDb);
      expect(told.rows[0]!.n).toBe(0);
    });

    describe('an Owner who is also an Admin of the Institution', () => {
      // The Admin is told as an Owner, so the Owners section decides and the staff section does not.
      beforeEach(async () => {
        await sql`insert into role_assignments (user_id, role_code, society_id, seat_no)
          values (${firstAdmin.person}, 2, ${societyId}, 2)`.execute(ownerDb);
      });

      it('is told while only the staff section is blocked', async () => {
        const lift = await blockSection('staff');
        // The two teachers are out and so is the Admin as an Admin; the parents and the Owner side of this person stay.
        expect((await sent({ institutionId: first })).recipientCount).toBe(4);
        await lift();
      });

      it('is skipped while the Owners section is blocked, with the Owner', async () => {
        const lift = await blockSection('owners');
        expect((await sent({ institutionId: first }, tokens.teacher!)).recipientCount).toBe(4);
        await lift();
        expect((await sent({ institutionId: first }, tokens.teacher!)).recipientCount).toBe(6);
      });
    });

    it('answers nothing about the blocks of another Society', async () => {
      const lift = await blockSection('students');
      const ask = (societyOfCaller: string) =>
        database.transaction(
          {
            personId: otherOwner.person,
            roleCode: 2,
            societyId: societyOfCaller,
            institutionIds: [],
          },
          async (tx) =>
            (
              await sql<{ b: boolean; old: boolean }>`select
                app_section_blocked(${societyId}::uuid, ${first}::uuid, 3::smallint) as b,
                app_students_section_blocked(${societyId}::uuid, ${first}::uuid) as old`.execute(tx)
            ).rows[0]!,
        );
      const other = await sql<{ society_id: string }>`select society_id from role_assignments
        where user_id = ${otherOwner.person} and role_code = 2`.execute(ownerDb);
      const asOther = await ask(other.rows[0]!.society_id);
      const asOwn = await ask(societyId);
      await lift();
      expect(asOther).toEqual({ b: false, old: false });
      expect(asOwn).toEqual({ b: true, old: true });
    });
  });

  describe('a teacher', () => {
    it('tells everyone of their home Institution, and may not name the teachers’ or the students’ group', async () => {
      await sent({}, tokens.teacher!);
      expect(await reached()).toEqual([
        'colleague',
        'firstAdmin',
        'owner',
        'parent-both',
        'parent-nine',
        'parent-ten',
      ]);
      for (const audienceType of [TEACHERS, STUDENTS]) {
        const refused = await send({ audienceType }, tokens.teacher!);
        expect(refused.status).toBe(403);
        expect(refused.body.code).toBe('AUDIENCE_NOT_ALLOWED');
      }
      expect((await send({ institutionId: second }, tokens.teacher!)).status).toBe(403);
    });

    it('tells the parents of a section they lead, and is refused another section', async () => {
      await sent({ audienceType: SECTION, targetSectionId: sectionNine }, tokens.teacher!);
      expect(await reached()).toEqual(['parent-both', 'parent-nine']);
      const refused = await send(
        { audienceType: SECTION, targetSectionId: sectionTen },
        tokens.teacher!,
      );
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('AUDIENCE_NOT_ALLOWED');
    });

    it('tells a student of their section and a colleague, and not a student of another', async () => {
      await sent({ audienceType: STUDENT, targetStudentId: students.nine }, tokens.teacher!);
      expect(await reached()).toEqual(['parent-nine']);
      const refused = await send(
        { audienceType: STUDENT, targetStudentId: students.ten },
        tokens.teacher!,
      );
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('AUDIENCE_NOT_ALLOWED');
      await sent(
        { audienceType: STAFF_MEMBER, targetStaffMemberId: colleague.id, title: 'Cover please' },
        tokens.teacher!,
      );
      expect(await reached('Cover please')).toEqual(['colleague']);
      expect(
        (
          await send(
            { audienceType: STAFF_MEMBER, targetStaffMemberId: secondStaff.id },
            tokens.teacher!,
          )
        ).status,
      ).toBe(404);
    });

    it('refuses a colleague of another Institution the teacher reaches as an extra one (403, not 404), and a student or section there', async () => {
      succeeded(
        await api('put', `/v1/staff/${meeraStaff.id}/institutions`, owner.token, {
          institutionIds: [second],
        }),
        200,
        'extra Institution',
      );
      const refused = await send(
        { audienceType: STAFF_MEMBER, targetStaffMemberId: secondStaff.id },
        tokens.teacher!,
      );
      expect([refused.status, refused.body.code]).toEqual([403, 'AUDIENCE_NOT_ALLOWED']);
      const student = await send(
        { audienceType: STUDENT, targetStudentId: students.second },
        tokens.teacher!,
      );
      expect([student.status, student.body.code]).toEqual([403, 'AUDIENCE_NOT_ALLOWED']);
    });
  });

  describe('who may call it', () => {
    it('is refused to a parent, and to a call with no key or a malformed one', async () => {
      expect((await send({}, tokens['parent-ten']!)).status).toBe(403);
      expect((await send({ institutionId: first }, owner.token, null)).status).toBe(400);
      expect((await send({ institutionId: first }, owner.token, 'not-a-key')).status).toBe(400);
      expect((await rows()).length).toBe(0);
    });

    it('refuses a title or a body that is blank or too long, and an audience that does not exist', async () => {
      for (const fields of [
        { title: '   ' },
        { title: 'x'.repeat(101) },
        { body: '' },
        { body: 'y'.repeat(1001) },
        { audienceType: 7 },
      ]) {
        const res = await send({ institutionId: first, ...fields });
        expect({ fields, status: res.status }).toEqual({ fields, status: 400 });
      }
      expect((await rows()).length).toBe(0);
    });
  });

  describe('a retry', () => {
    it('tells no one twice and sends the first answer again', async () => {
      const key = randomUUID();
      const one = await send({ institutionId: first }, owner.token, key);
      const two = await send({ institutionId: first }, owner.token, key);
      expect([one.status, two.status]).toEqual([202, 202]);
      expect(two.body.data).toEqual(one.body.data);
      expect(two.headers['idempotent-replayed']).toBe('true');
      await drain();
      expect(await mine(tokens.teacher!)).toHaveLength(1);
      expect((await rows()).length).toBe(1);
      const other = await send({ institutionId: first, title: 'Another' }, owner.token, key);
      expect(other.status).toBe(422);
      expect(other.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });
  });

  describe('the record', () => {
    it('is audited, and is read only inside its Society', async () => {
      const result = await sent({ institutionId: first });
      const entries = await readAuditRows<{ action: string; new_values: Record<string, unknown> }>(
        ownerDb,
        sql`entity_id = ${result.id}`,
      );
      expect(entries).toEqual([
        expect.objectContaining({
          action: 'announcement.send',
          new_values: expect.objectContaining({ audienceType: ALL, recipientCount: 6 }),
        }),
      ]);
      const elsewhere = await database.transaction(
        {
          personId: otherOwner.person,
          roleCode: 2,
          societyId: await societyOf(otherOwner),
          institutionIds: [],
        },
        async (tx) => (await sql`select id from announcements`.execute(tx)).rows,
      );
      expect(elsewhere).toEqual([]);
    });

    it('shows a Society-wide announcement to the Owner and to no Admin or teacher', async () => {
      await sent({});
      await sent({ institutionId: first, title: 'Only first' });
      expect(await readInstitutions(owner.person, 2, [first, second])).toEqual(
        [first, null].toSorted(),
      );
      expect(await readInstitutions(firstAdmin.person, 3, [first])).toEqual([first]);
      expect(await readInstitutions(secondAdmin.person, 3, [second])).toEqual([]);
      expect(await readInstitutions(meeraStaff.person.id, 4, [first])).toEqual([first]);
    });

    it('is never changed or removed by the app role', async () => {
      await sent({ institutionId: first });
      await expect(
        database.transaction(
          { personId: owner.person, roleCode: 2, societyId, institutionIds: [first] },
          (tx) => sql`update announcements set title = 'x'`.execute(tx),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        database.transaction(
          { personId: owner.person, roleCode: 2, societyId, institutionIds: [first] },
          (tx) => sql`delete from announcements`.execute(tx),
        ),
      ).rejects.toThrow(/permission denied/);
    });
  });

  describe('ANN-02 audiences', () => {
    it('shows an Owner every Institution and all the group audiences', async () => {
      const res = await api('get', '/v1/announcements/audiences', owner.token);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        audienceTypes: [1, 2, 3, 5, 6],
        allInstitutions: true,
        sectionIds: [],
      });
      expect((res.body.data.institutionIds as string[]).toSorted()).toEqual(
        [first, second].toSorted(),
      );
    });

    it('shows an Admin their own Institutions, and a teacher their home Institution and the sections they lead', async () => {
      const admin = await api('get', '/v1/announcements/audiences', firstAdmin.token);
      expect(admin.body.data).toMatchObject({ allInstitutions: false, institutionIds: [first] });
      const teacher = await api('get', '/v1/announcements/audiences', tokens.teacher!);
      expect(teacher.body.data).toMatchObject({
        audienceTypes: [1, 4, 5, 6],
        allInstitutions: false,
        institutionIds: [first],
        sectionIds: [sectionNine],
      });
    });

    it('is refused to a parent', async () => {
      expect((await api('get', '/v1/announcements/audiences', tokens['parent-ten']!)).status).toBe(
        403,
      );
    });
  });

  /** The Institutions of the announcements a person sees in the database, as the role and scope given. */
  const readInstitutions = (personId: string, roleCode: number, institutionIds: string[]) =>
    database.transaction({ personId, roleCode, societyId, institutionIds }, async (tx) =>
      (
        await sql<{
          institution_id: string | null;
        }>`select institution_id from announcements`.execute(tx)
      ).rows
        .map((row) => row.institution_id)
        .toSorted(),
    );

  const societyOf = async (person: SignedInPerson) =>
    (
      await sql<{ society_id: string }>`
        select society_id from role_assignments where user_id = ${person.person} and revoked_at is null limit 1`.execute(
        ownerDb,
      )
    ).rows[0]!.society_id;
});
