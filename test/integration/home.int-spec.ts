import request from 'supertest';
import { sql, Kysely, PostgresDialect } from 'kysely';
import { newId } from '../../src/common/ids/ids.js';
import { EnquiryService } from '../../src/modules/admissions/index.js';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { JobRunner } from '../../src/platform/jobs/index.js';
import { PushSender } from '../../src/platform/notifications/index.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit, succeeded, type SchoolStaff } from '../support/school-kit.js';
import { signInMobile } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const TEACHER = 4;
/** A Tuesday, in the middle of the academic year the tests make (June to March). */
const TODAY = '2026-11-17';

type Card = Record<string, unknown> | unknown[] | number | null;
interface Home {
  data: Record<string, Card>;
  meta: { failedCards: string[] };
}

const guardianOf = (email: string) => ({
  firstName: 'Ravi',
  relation: 1,
  phone: { countryCode: '91', number: '9845012345' },
  email,
  isPrimary: true,
  isEmergencyContact: true,
});
const parentEmail = () => `${Math.random().toString(36).slice(2)}@parent.test`;
const fieldsOf = (res: { body: { errors?: { field: string; code: string }[] } }) =>
  Object.fromEntries((res.body.errors ?? []).map((e) => [e.field, e.code]));

describe('HOME-01 the home screen (API design 10.27)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let runner: JobRunner;
  let admin: string;

  let societyA: string;
  let first: string;
  let second: string;
  let year: string;
  let classId: string;
  let sectionA: string;
  let sectionB: string;
  let maths: string;
  let owner: SignedInPerson;
  let firstAdmin: SignedInPerson;
  let secondAdmin: SignedInPerson;
  let anna: SchoolStaff;
  let ben: SchoolStaff;
  let annaToken: string;
  let benToken: string;
  let childA: string;
  let childB: string;
  let parentA: string;
  let parentB: string;
  let otherParent: string;
  let otherChild: string;

  const home = async (query: string, token: string): Promise<Home> => {
    const res = await api('get', `/v1/home${query}`, token);
    succeeded(res, 200, 'home');
    return res.body as unknown as Home;
  };
  const refused = async (query: string, token: string) => {
    const res = await api('get', `/v1/home${query}`, token);
    return [res.status, res.body.code, fieldsOf(res)] as const;
  };
  const asOwner = () => ({
    societyId: societyA,
    institutionIds: [first],
    roleCode: 2,
    personId: owner.person,
  });
  const drain = async () => {
    while (await runner.runNext()) {
      // the worker writes the notices
    }
  };
  const picture = (token: string) =>
    kit.readyFile(
      token,
      first,
      { purpose: 11, contentType: 'image/jpeg', fileName: 'banner.jpg' },
      true,
    );
  const banner = async (fields: object = {}) =>
    succeeded(
      await api('post', '/v1/ad-banners', owner.token, {
        scope: 2,
        institutionId: first,
        title: 'Admissions open',
        imageFileId: await picture(owner.token),
        startDate: '2026-11-01',
        endDate: '2026-12-31',
        ...fields,
      }),
      201,
      'banner',
    );
  const enquiry = async (fields: object = {}) =>
    succeeded(
      await api('post', '/v1/admission-enquiries', owner.token, {
        institutionId: first,
        studentFirstName: 'Aarav',
        classId,
        studentPhone: { countryCode: '91', number: '9876500100' },
        email: 'aarav.parent@example.com',
        ...fields,
      }),
      201,
      'enquiry',
    ).body.data as unknown as { id: string };
  const enrolmentOf = async (studentId: string) =>
    database.transaction(
      asOwner(),
      async (tx) =>
        (
          await sql<{
            id: string;
          }>`select id from student_enrolments where student_id = ${studentId}`.execute(tx)
        ).rows[0]!.id,
    );
  /** A result of the exam published for the section and frozen for the student, as the publication writes it. */
  const publishedResult = async (
    studentId: string,
    sectionId: string,
    name: string,
    withdrawn = false,
  ) => {
    const exam = succeeded(
      await api('post', '/v1/exams', owner.token, {
        institutionId: first,
        name,
        examType: 1,
        startDate: '2026-11-02',
        endDate: '2026-11-06',
      }),
      201,
      'exam',
    ).body.data as unknown as { id: string };
    const enrolment = await enrolmentOf(studentId);
    await database.transaction(asOwner(), async (tx) => {
      const publication = (
        await sql<{ id: string }>`
          insert into result_publications (society_id, institution_id, academic_year_id, exam_id, section_id,
            published_by, total_students, passed_students)
          values (${societyA}, ${first}, ${year}, ${exam.id}, ${sectionId}, ${owner.person}, 1, 1)
          returning id`.execute(tx)
      ).rows[0]!;
      await sql`insert into published_results (result_publication_id, student_enrolment_id, society_id,
          institution_id, total_obtained, total_max, percentage, is_passed, subject_results)
        values (${publication.id}, ${enrolment}, ${societyA}, ${first}, 80, 100, 80, true, '[]'::jsonb)`.execute(
        tx,
      );
      if (withdrawn) {
        await sql`update result_publications set publication_status = 0, withdrawn_at = now(),
            withdrawn_by = ${owner.person}, withdraw_reason = 'Marks to be checked' where id = ${publication.id}`.execute(
          tx,
        );
      }
    });
  };

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    await sql`select maintenance.ensure_inbox_partitions(date '2026-11-01', 1)`.execute(ownerDb);
    t = await createTestApp({ imports: [FixtureModule] });
    database = t.app.get(DatabaseService);
    fixtures = new PlatformFixtures(t, ownerDb);
    api = apiCaller(t);
    kit = new SchoolKit(t, api);
    runner = t.app.get(JobRunner);
    vi.spyOn(t.app.get(PushSender, { strict: false }), 'send').mockImplementation((messages) =>
      Promise.resolve(messages.map(() => 'sent' as const)),
    );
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
    const predefinedClass = (await kit.masters(admin, 'predefined-classes')).find(
      (c) => c.code === 'C10',
    )!.id;
    const predefinedSections = await kit.masters(admin, 'predefined-sections');
    societyA = await kit.society(admin);
    owner = await fixtures.owner(societyA);
    first = await kit.institution(owner.token, categoryId);
    second = await kit.institution(owner.token, categoryId);
    year = await kit.year(owner.token, first);
    await kit.year(owner.token, second);
    firstAdmin = await fixtures.institutionAdmin(societyA, [first]);
    secondAdmin = await fixtures.institutionAdmin(societyA, [second]);
    classId = await kit.klass(owner.token, first, predefinedClass);
    const sectionOf = (code: string) =>
      kit.section(owner.token, classId, predefinedSections.find((s) => s.code === code)!.id);
    sectionA = await sectionOf('A');
    sectionB = await sectionOf('B');
    maths = await kit.subject(owner.token, 'Mathematics');
    const person = (name: string) =>
      kit.staff(owner.token, first, categoryId, { firstName: name, lastName: 'Rao' });
    anna = await person('Anna');
    ben = await person('Ben');
    for (const staff of [anna, ben]) {
      succeeded(
        await api('put', `/v1/staff/${staff.id}/subjects`, owner.token, { subjectIds: [maths] }),
        200,
        'subjects',
      );
    }
    succeeded(
      await api('post', '/v1/teaching-assignments', owner.token, {
        staffMemberId: anna.id,
        academicYearId: year,
        sectionId: sectionA,
        subjectId: maths,
      }),
      201,
      'assignment',
    );
    succeeded(
      await api('put', `/v1/staff/${ben.id}/class-teacher`, owner.token, {
        academicYearId: year,
        sectionId: sectionB,
      }),
      200,
      'class teacher',
    );
    annaToken = await kit.actingAs(anna.person.email, TEACHER, societyA);
    benToken = await kit.actingAs(ben.person.email, TEACHER, societyA);
    const emails = [parentEmail(), parentEmail(), parentEmail()];
    const child = async (sectionId: string, email: string, name: string) =>
      (
        await kit.student(
          owner.token,
          first,
          { academicYearId: year, classId, sectionId },
          { firstName: name, guardians: [guardianOf(email)] },
        )
      ).id;
    childA = await child(sectionA, emails[0]!, 'Asha');
    childB = await child(sectionB, emails[1]!, 'Bala');
    otherChild = await child(sectionB, emails[2]!, 'Chitra');
    parentA = (await signInMobile(t, emails[0]!)).accessToken;
    parentB = (await signInMobile(t, emails[1]!)).accessToken;
    otherParent = (await signInMobile(t, emails[2]!)).accessToken;
    // Tuesday's timetable: Anna teaches Mathematics to section A in the first period.
    const slot = succeeded(
      await api('post', '/v1/timetable/time-slots', owner.token, {
        institutionId: first,
        periodNo: 1,
        startTime: '08:30',
        endTime: '09:10',
      }),
      201,
      'time slot',
    ).body.data as unknown as { id: string };
    succeeded(
      await api('post', '/v1/timetable/entries', owner.token, {
        sectionId: sectionA,
        dayOfWeek: 2,
        timeSlotId: slot.id,
        subjectId: maths,
        staffMemberId: anna.id,
      }),
      201,
      'entry',
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(t.app.get(PushSender, { strict: false }), 'send').mockImplementation((messages) =>
      Promise.resolve(messages.map(() => 'sent' as const)),
    );
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('an Owner and an Admin', () => {
    it('get the four tiles, what to follow up and the latest admissions of the Institution', async () => {
      const due = await enquiry({ studentFirstName: 'Due', followUpDate: TODAY });
      await enquiry({ studentFirstName: 'Later', followUpDate: '2026-11-30' });
      const done = await enquiry({ studentFirstName: 'Done' });
      succeeded(
        await api('post', `/v1/admission-enquiries/${done.id}/follow-up`, owner.token, {
          version: 1,
          enquiryStatus: 5,
        }),
        200,
        'follow-up',
      );
      succeeded(
        await api('post', '/v1/events', owner.token, {
          title: 'Annual Day',
          startDate: '2026-11-25',
          endDate: '2026-11-25',
          durationLabel: '1 Day',
          scope: 2,
          institutionId: first,
        }),
        201,
        'event',
      );
      await banner();
      for (const token of [owner.token, firstAdmin.token]) {
        const { data, meta } = await home(`?institutionId=${first}`, token);
        expect(meta).toEqual({ failedCards: [] });
        expect(data.greeting).toMatchObject({
          roleName: expect.any(String) as string,
          date: TODAY,
        });
        expect(data.tiles).toEqual({
          totalStudents: 3,
          teachersAndStaff: 2,
          pendingAdmissions: 2,
          upcomingEvents: 1,
        });
        expect(
          (data.actionRequired as { id: string; studentName: string }[]).map((e) => e.id),
        ).toEqual([due.id]);
        expect(
          (data.recentAdmissions as { studentName: string }[]).map((e) => e.studentName),
        ).toEqual(['Done', 'Later', 'Due']);
        expect(data.upcomingEvents).toEqual([
          expect.objectContaining({ title: 'Annual Day', startDate: '2026-11-25' }),
        ]);
        expect(data.banners).toEqual([
          expect.objectContaining({
            title: 'Admissions open',
            image: { id: expect.any(String) as string, url: expect.any(String) as string },
          }),
        ]);
        expect(data).not.toHaveProperty('todayTimetable');
        expect(data).not.toHaveProperty('recentMarks');
      }
    });

    it('count only the Institution asked for, and are refused another they do not reach', async () => {
      await enquiry();
      const other = await home(`?institutionId=${second}`, owner.token);
      expect(other.data.tiles).toEqual({
        totalStudents: 0,
        teachersAndStaff: 0,
        pendingAdmissions: 0,
        upcomingEvents: 0,
      });
      expect(await refused(`?institutionId=${second}`, firstAdmin.token)).toEqual([
        404,
        'NOT_FOUND',
        {},
      ]);
      expect((await home(`?institutionId=${second}`, secondAdmin.token)).meta.failedCards).toEqual(
        [],
      );
    });

    it('show an enquiry that is due only while it is open, and the oldest date first', async () => {
      await enquiry({ studentFirstName: 'Today', followUpDate: TODAY });
      const closed = await enquiry({ studentFirstName: 'Closed', followUpDate: TODAY });
      succeeded(
        await api('post', `/v1/admission-enquiries/${closed.id}/follow-up`, owner.token, {
          version: 1,
          enquiryStatus: 7,
        }),
        200,
        'close',
      );
      const { data } = await home(`?institutionId=${first}`, owner.token);
      expect((data.actionRequired as { studentName: string }[]).map((e) => e.studentName)).toEqual([
        'Today',
      ]);
    });
  });

  describe('a teacher', () => {
    it('gets today’s lessons, the diary they wrote, and no attendance card when they lead no section', async () => {
      succeeded(
        await api('post', '/v1/diary-entries', annaToken, {
          sectionId: sectionA,
          subjectId: maths,
          diaryDate: TODAY,
          description: 'Exercise 4.2',
        }),
        201,
        'diary',
      );
      // Another teacher's entry in the same Institution is not on Anna's home.
      await database.transaction(asOwner(), (tx) =>
        sql`insert into diary_entries (society_id, institution_id, academic_year_id, section_id, subject_id,
              staff_member_id, diary_date, description)
            values (${societyA}, ${first}, ${year}, ${sectionA}, ${maths}, ${ben.id}, ${TODAY}, 'Ben’s entry')`.execute(
          tx,
        ),
      );
      const { data, meta } = await home(`?institutionId=${first}`, annaToken);
      expect(meta.failedCards).toEqual([]);
      expect(data.todayTimetable).toEqual([
        expect.objectContaining({
          periodNo: 1,
          startTime: '08:30',
          endTime: '09:10',
          subject: { id: maths, name: 'Mathematics' },
          sectionName: 'A',
        }),
      ]);
      expect(data.attendanceCard).toBeNull();
      expect(data.recentDiaryEntries).toEqual([
        expect.objectContaining({
          description: 'Exercise 4.2',
          subject: { id: maths, name: 'Mathematics' },
        }),
      ]);
      expect(data.recentResults).toEqual([]);
      expect(data).not.toHaveProperty('tiles');
    });

    it('sees the class teacher’s section count before and after attendance is submitted, and the results published', async () => {
      const before = (await home(`?institutionId=${first}`, benToken)).data.attendanceCard;
      expect(before).toMatchObject({
        section: { id: sectionB, name: 'B', className: '10th' },
        date: TODAY,
        rosterCount: 2,
        presentCount: 2,
        isSubmitted: false,
        canMark: true,
      });
      succeeded(
        (await request(t.app.getHttpServer())
          .post('/v1/attendance/sessions')
          .set('Authorization', `Bearer ${benToken}`)
          .set('Idempotency-Key', newId())
          .send({
            sectionId: sectionB,
            attendanceDate: TODAY,
            rosterCount: 2,
            exceptions: [{ studentEnrolmentId: await enrolmentOf(childB), attendanceStatus: 2 }],
          })) as never,
        201,
        'attendance',
      );
      const after = (await home(`?institutionId=${first}`, benToken)).data.attendanceCard;
      expect(after).toMatchObject({ rosterCount: 2, presentCount: 1, isSubmitted: true });
      await publishedResult(childB, sectionB, 'Unit Test 1');
      // A withdrawn publication is no longer shown.
      await publishedResult(childB, sectionB, 'Unit Test 2', true);
      const { data } = await home(`?institutionId=${first}`, benToken);
      expect(data.recentResults).toEqual([
        expect.objectContaining({
          exam: expect.objectContaining({ name: 'Unit Test 1' }) as object,
          section: { id: sectionB, name: 'B', className: '10th' },
          totalStudents: 1,
          passedStudents: 1,
        }),
      ]);
    });
  });

  describe('a parent', () => {
    it('gets the child’s lessons, attendance, marks and diary notes, the notices unread and the carousel', async () => {
      await banner({ audience: 3, title: 'For staff' });
      await banner({ audience: 2, title: 'For parents' });
      await banner({ title: 'Over', startDate: '2026-10-01', endDate: '2026-10-31' });
      succeeded(
        await api('post', '/v1/diary-entries', annaToken, {
          sectionId: sectionA,
          subjectId: maths,
          diaryDate: TODAY,
          description: 'Exercise 4.2',
        }),
        201,
        'diary',
      );
      await drain();
      await publishedResult(childA, sectionA, 'Unit Test 1');
      const { data, meta } = await home(`?studentId=${childA}`, parentA);
      expect(meta.failedCards).toEqual([]);
      expect(data.unreadCount).toBe(1);
      expect((data.banners as { title: string }[]).map((b) => b.title)).toEqual(['For parents']);
      expect(data.todayTimetable).toEqual([
        expect.objectContaining({ periodNo: 1, subject: { id: maths, name: 'Mathematics' } }),
      ]);
      expect(data.attendanceCard).toEqual({
        date: TODAY,
        todayStatus: 'not_marked',
        holidayTitle: null,
        month: '2026-11',
        monthPercentage: null,
      });
      expect(data.recentMarks).toEqual([
        {
          exam: expect.objectContaining({ name: 'Unit Test 1' }) as object,
          publishedAt: expect.any(String) as string,
          totalObtained: 80,
          totalMax: 100,
          percentage: 80,
          gradeName: null,
          isPassed: true,
        },
      ]);
      expect(data.diaryNotes).toEqual([
        expect.objectContaining({
          description: 'Exercise 4.2',
          teacher: expect.anything() as object,
        }),
      ]);
      expect(data).not.toHaveProperty('tiles');
    });

    it('is told only about their own child', async () => {
      expect(await refused(`?studentId=${childA}`, parentB)).toEqual([404, 'NOT_FOUND', {}]);
      expect((await home(`?studentId=${childB}`, parentB)).meta.failedCards).toEqual([]);
      expect(otherChild).not.toBe(childB);
      expect((await home(`?studentId=${otherChild}`, otherParent)).meta.failedCards).toEqual([]);
    });

    it('sees no banner meant for staff', async () => {
      await banner({ audience: 3 });
      const { data } = await home(`?studentId=${childA}`, parentA);
      expect(data.banners).toEqual([]);
    });
  });

  describe('the request', () => {
    it('names an Institution, or a child for a parent, and nothing else', async () => {
      expect(await refused('', owner.token)).toEqual([
        400,
        'VALIDATION_FAILED',
        { institutionId: 'REQUIRED' },
      ]);
      expect(await refused(`?institutionId=${first}&studentId=${childA}`, annaToken)).toEqual([
        400,
        'VALIDATION_FAILED',
        { studentId: 'FIELD_NOT_ALLOWED' },
      ]);
      expect(await refused('', parentA)).toEqual([
        400,
        'VALIDATION_FAILED',
        { studentId: 'REQUIRED' },
      ]);
      expect(await refused(`?studentId=${childA}&institutionId=${first}`, parentA)).toEqual([
        400,
        'VALIDATION_FAILED',
        { institutionId: 'FIELD_NOT_ALLOWED' },
      ]);
      expect(await refused('?institutionId=nope', owner.token)).toEqual([
        400,
        'VALIDATION_FAILED',
        { institutionId: 'INVALID_FORMAT' },
      ]);
    });

    it('is refused to the Super Admin and without a session', async () => {
      expect((await api('get', `/v1/home?institutionId=${first}`, admin)).status).toBe(403);
      expect((await api('get', `/v1/home?institutionId=${first}`, 'nope')).status).toBe(401);
    });
  });

  describe('a card that fails', () => {
    it('is null and named, while every other card still loads', async () => {
      vi.spyOn(t.app.get(EnquiryService, { strict: false }), 'overview').mockRejectedValue(
        new Error('the admissions are down'),
      );
      const { data, meta } = await home(`?institutionId=${first}`, owner.token);
      expect(meta.failedCards.toSorted()).toEqual(['actionRequired', 'recentAdmissions', 'tiles']);
      expect(data.tiles).toBeNull();
      expect(data.actionRequired).toBeNull();
      expect(data.recentAdmissions).toBeNull();
      expect(data.greeting).toMatchObject({ date: TODAY });
      expect(data.unreadCount).toBe(0);
      expect(data.banners).toEqual([]);
      expect(data.upcomingEvents).toEqual([]);
    });
  });
});
