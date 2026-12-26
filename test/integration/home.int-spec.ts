import request from 'supertest';
import { sql, Kysely, PostgresDialect } from 'kysely';
import { newId } from '../../src/common/ids/ids.js';
import { addDays } from '../../src/common/time/calendar-days.js';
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

  /** The three students of the first Institution, in a fixed order. */
  const studentIds = () =>
    database.transaction(asOwner(), async (tx) =>
      (
        await sql<{
          id: string;
        }>`select id from students where institution_id = ${first} order by id`.execute(tx)
      ).rows.map((row) => row.id),
    );

  /** A holiday of today for every class of the first Institution. */
  const holiday = async (holidayForStudents: boolean) =>
    succeeded(
      await api('post', '/v1/events', owner.token, {
        title: 'Founders Day',
        startDate: TODAY,
        endDate: TODAY,
        durationLabel: '1 Day',
        scope: 2,
        institutionId: first,
        isHoliday: true,
        holidayType: 1,
        holidayForStudents,
        holidayForStaff: !holidayForStudents,
      }),
      201,
      'holiday',
    );

  /** The diary entries due on Anna's home. */
  const diaryDue = async () =>
    (await home(`?institutionId=${first}`, annaToken)).data.diaryDue as number;

  const trendOf = async () => {
    const { data } = await home(`?institutionId=${first}`, owner.token);
    return {
      points: (data.studentTrend as { students: number }[]).map((p) => p.students),
      tile: (data.tiles as { totalStudents: number }).totalStudents,
    };
  };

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
      succeeded(
        await api('post', '/v1/events', owner.token, {
          title: 'Winter break',
          startDate: '2026-11-24',
          endDate: '2026-11-24',
          durationLabel: '1 Day',
          scope: 2,
          institutionId: first,
          isHoliday: true,
          holidayType: 1,
          holidayForStudents: false,
          holidayForStaff: true,
        }),
        201,
        'holiday',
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
        });
        expect(
          (data.actionRequired as { id: string; studentName: string }[]).map((e) => e.id),
        ).toEqual([due.id]);
        expect(
          (data.recentAdmissions as { studentName: string }[]).map((e) => e.studentName),
        ).toEqual(['Done', 'Later', 'Due']);
        expect(data.upcomingEvents).toEqual([
          expect.objectContaining({ title: 'Winter break', isHoliday: true }),
          expect.objectContaining({ title: 'Annual Day', startDate: '2026-11-25' }),
        ]);
        expect(data.banners).toEqual([
          expect.objectContaining({
            title: 'Admissions open',
            image: { id: expect.any(String) as string, url: expect.any(String) as string },
          }),
        ]);
        expect(data.admissionsSplit).toEqual({ newEnquiries: 2, visited: 0, followUpsDue: 1 });
        expect(data.feesSnapshot).toEqual({
          total: '0.00',
          collected: '0.00',
          pending: '0.00',
          collectedPercent: null,
        });
        expect((data.weekAttendance as { days: unknown[] }).days).toHaveLength(7);
        expect(data).not.toHaveProperty('todayTimetable');
        expect(data).not.toHaveProperty('recentMarks');
      }
    });

    it('draw the roll over eight weeks from the admission dates, and leave out who left', async () => {
      const students = await studentIds();
      // Admitted in September, October and November; the first left on 5 November.
      const admitted = ['2026-09-01', '2026-10-15', '2026-11-12'];
      await database.transaction(asOwner(), async (tx) => {
        for (const [index, id] of students.entries()) {
          await sql`update students set admission_date = ${admitted[index]!}::date
              where id = ${id}`.execute(tx);
        }
        await sql`update students set status = 0, inactive_reason = 1,
            inactive_at = '2026-11-05T06:00:00Z' where id = ${students[0]!}`.execute(tx);
      });
      for (const token of [owner.token, firstAdmin.token]) {
        const { data, meta } = await home(`?institutionId=${first}`, token);
        expect(meta.failedCards).toEqual([]);
        expect(data.studentTrend).toEqual([
          { date: '2026-09-29', students: 1 },
          { date: '2026-10-06', students: 1 },
          { date: '2026-10-13', students: 1 },
          { date: '2026-10-20', students: 2 },
          { date: '2026-10-27', students: 2 },
          { date: '2026-11-03', students: 2 },
          { date: '2026-11-10', students: 1 },
          { date: '2026-11-17', students: 2 },
        ]);
        // The last point is the tile.
        expect((data.tiles as { totalStudents: number }).totalStudents).toBe(2);
      }
      const other = await home(`?institutionId=${second}`, owner.token);
      expect((other.data.studentTrend as { students: number }[]).map((p) => p.students)).toEqual(
        Array(8).fill(0),
      );
    });

    it('count a student on the day admitted and not on the day deactivated, from the day the record was made when no admission date was given', async () => {
      const [leaver, undated, early] = await studentIds();
      await database.transaction(asOwner(), async (tx) => {
        // Admitted on a point day, and gone on another (11:30 in India, so the same day there).
        await sql`update students set admission_date = '2026-10-27',
            status = 0, inactive_reason = 3, inactive_at = '2026-11-10T06:00:00Z' where id = ${leaver!}`.execute(
          tx,
        );
        // No admission date: the day the record was made, which at 01:30 on 13 October in India is still 12 October UTC.
        await sql`update students set admission_date = null, created_at = '2026-10-12T20:00:00Z'
            where id = ${undated!}`.execute(tx);
        // An admission date after today (STU-02 takes one): active already, so on today's point and no earlier.
        await sql`update students set admission_date = '2026-11-20' where id = ${early!}`.execute(
          tx,
        );
      });
      const { points, tile } = await trendOf();
      expect(points).toEqual([0, 0, 1, 1, 2, 2, 1, 2]);
      expect(points.at(-1)).toBe(tile);
    });

    it('leave a record cancelled as created by mistake off every day', async () => {
      const [mistake, middle, third] = await studentIds();
      await database.transaction(asOwner(), async (tx) => {
        await sql`update students set admission_date = '2026-09-01',
            status = 0, inactive_reason = 2, inactive_at = '2026-11-05T06:00:00Z' where id = ${mistake!}`.execute(
          tx,
        );
        await sql`update students set admission_date = '2026-10-15'
            where id = ${middle!}`.execute(tx);
        await sql`update students set admission_date = '2026-11-12'
            where id = ${third!}`.execute(tx);
      });
      const { points, tile } = await trendOf();
      expect(points).toEqual([0, 0, 0, 1, 1, 1, 1, 2]);
      expect(points.at(-1)).toBe(tile);
    });

    it('tell the week and the one before from the registers taken, weighed by students', async () => {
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
      const register = (
        section: string,
        date: string,
        counts: { roster: number; absent?: number; late?: number; half?: number },
        status = 1,
      ) =>
        sql`insert into attendance_sessions (society_id, institution_id, academic_year_id, section_id,
              attendance_date, roster_count, absent_count, late_count, half_day_count, status, submitted_by)
            values (${societyA}, ${first}, ${year}, ${section}, ${date}, ${counts.roster}, ${counts.absent ?? 0},
              ${counts.late ?? 0}, ${counts.half ?? 0}, ${status}, ${owner.person})`;
      await database.transaction(asOwner(), async (tx) => {
        // Yesterday: all 2 present. A week ago: 4 on the roll, one absent, one late, two half days (Present 0).
        await register(sectionA, '2026-11-16', { roster: 2 }).execute(tx);
        await register(sectionB, '2026-11-09', { roster: 4, absent: 1, late: 1, half: 2 }).execute(
          tx,
        );
        // Six days ago is the first day of this week, not the last of the week before: nobody came.
        await register(sectionA, '2026-11-11', { roster: 2, absent: 2 }).execute(tx);
        // Not counted: older than the fortnight, and a register that was voided.
        await register(sectionB, '2026-11-03', { roster: 10, absent: 10 }).execute(tx);
        await register(sectionA, '2026-11-12', { roster: 5, absent: 5 }, 0).execute(tx);
      });
      const { data, meta } = await home(`?institutionId=${first}`, owner.token);
      expect(meta.failedCards).toEqual([]);
      const week = data.weekAttendance as {
        days: { date: string; percentage: number | null }[];
        weekPercentage: number | null;
        previousWeekPercentage: number | null;
      };
      expect(week.days.map((day) => day.date)).toEqual([
        '2026-11-11',
        '2026-11-12',
        '2026-11-13',
        '2026-11-14',
        '2026-11-15',
        '2026-11-16',
        '2026-11-17',
      ]);
      expect(week.days.map((day) => day.percentage)).toEqual([0, null, null, null, null, 100, 50]);
      // (0 + 2 + 1) of 6.
      expect(week.weekPercentage).toBe(50);
      // Late counts as attended and a half day as half: (0 + 1 + 1) of 4.
      expect(week.previousWeekPercentage).toBe(50);
      expect((await home(`?institutionId=${second}`, owner.token)).data.weekAttendance).toEqual(
        expect.objectContaining({ weekPercentage: null, previousWeekPercentage: null }),
      );
    });

    it('add up what the current year has billed and collected, and nothing of another Institution', async () => {
      succeeded(
        await api('post', '/v1/fee-structures', owner.token, {
          institutionId: first,
          academicYearId: year,
          classId,
          applyTo: 1,
          categories: [{ categoryName: 'Tuition', amount: '30000.00', displayOrder: 0 }],
          instalments: [{ instalmentNo: 1, dueDate: '2026-12-01' }],
        }),
        201,
        'fee structure',
      );
      const account = await database.transaction(
        asOwner(),
        async (tx) =>
          (await sql<{ id: string }>`select id from student_fee_accounts limit 1`.execute(tx))
            .rows[0]!.id,
      );
      succeeded(
        (await request(t.app.getHttpServer())
          .post(`/v1/fee-accounts/${account}/payments`)
          .set('Authorization', `Bearer ${owner.token}`)
          .set('Idempotency-Key', newId())
          .send({ amount: '9000.00', paidDate: '2026-11-10', paymentMode: 1 })) as never,
        201,
        'payment',
      );
      for (const token of [owner.token, firstAdmin.token]) {
        const { data, meta } = await home(`?institutionId=${first}`, token);
        expect(meta.failedCards).toEqual([]);
        expect(data.feesSnapshot).toEqual({
          total: '90000.00',
          collected: '9000.00',
          pending: '81000.00',
          collectedPercent: 10,
        });
      }
      expect((await home(`?institutionId=${second}`, owner.token)).data.feesSnapshot).toEqual(
        expect.objectContaining({ total: '0.00', collectedPercent: null }),
      );
      // A closed account is no longer billed: one of the two that took no payment.
      await database.transaction(asOwner(), (tx) =>
        sql`update student_fee_accounts set account_status = 0
              where id = (select id from student_fee_accounts where id <> ${account} order by id limit 1)`.execute(
          tx,
        ),
      );
      expect((await home(`?institutionId=${first}`, owner.token)).data.feesSnapshot).toEqual({
        total: '60000.00',
        collected: '9000.00',
        pending: '51000.00',
        collectedPercent: 15,
      });
      // Once the next year is the current one, the accounts of this year are not on the snapshot.
      await database.transaction(asOwner(), async (tx) => {
        await sql`update academic_years set is_current = false where id = ${year}`.execute(tx);
        await sql`insert into academic_years (society_id, institution_id, name, start_date, end_date, is_current)
            values (${societyA}, ${first}, '2027-28', '2027-04-01', '2028-03-31', true)`.execute(
          tx,
        );
      });
      expect((await home(`?institutionId=${first}`, owner.token)).data.feesSnapshot).toEqual({
        total: '0.00',
        collected: '0.00',
        pending: '0.00',
        collectedPercent: null,
      });
    });

    it('count only the Institution asked for, and are refused another they do not reach', async () => {
      await enquiry();
      const other = await home(`?institutionId=${second}`, owner.token);
      expect(other.data.tiles).toEqual({
        totalStudents: 0,
        teachersAndStaff: 0,
        pendingAdmissions: 0,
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

    it('counts the lessons of today that have no diary entry, and stops when anyone writes it', async () => {
      // Anna has one lesson today, Mathematics in section A.
      expect(await diaryDue()).toBe(1);
      // An entry of another day does not settle it.
      await database.transaction(asOwner(), (tx) =>
        sql`insert into diary_entries (society_id, institution_id, academic_year_id, section_id, subject_id,
              staff_member_id, diary_date, description)
            values (${societyA}, ${first}, ${year}, ${sectionA}, ${maths}, ${anna.id}, ${addDays(TODAY, -1)}, 'Yesterday')`.execute(
          tx,
        ),
      );
      expect(await diaryDue()).toBe(1);
      // An entry of a colleague for the same section and subject does.
      await database.transaction(asOwner(), (tx) =>
        sql`insert into diary_entries (society_id, institution_id, academic_year_id, section_id, subject_id,
              staff_member_id, diary_date, description)
            values (${societyA}, ${first}, ${year}, ${sectionA}, ${maths}, ${ben.id}, ${TODAY}, 'Ben’s entry')`.execute(
          tx,
        ),
      );
      expect(await diaryDue()).toBe(0);
      // A teacher with no lesson today has none due, and an Admin's home has no such card.
      expect((await home(`?institutionId=${first}`, benToken)).data.diaryDue).toBe(0);
      expect((await home(`?institutionId=${first}`, owner.token)).data).not.toHaveProperty(
        'diaryDue',
      );
    });

    it('counts no diary entry due on a day the class has a holiday, and still counts one that is not for students', async () => {
      expect(await diaryDue()).toBe(1);
      await holiday(false);
      expect(await diaryDue()).toBe(1);
      await holiday(true);
      expect(await diaryDue()).toBe(0);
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
        recentDays: [],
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

    it('sees a coming holiday for students among the events, and none for staff alone', async () => {
      for (const [title, holidayForStudents] of [
        ['Staff training', false],
        ['Winter break', true],
      ] as const) {
        succeeded(
          await api('post', '/v1/events', owner.token, {
            title,
            startDate: '2026-11-24',
            endDate: '2026-11-24',
            durationLabel: '1 Day',
            scope: 2,
            institutionId: first,
            isHoliday: true,
            holidayType: 1,
            holidayForStudents,
            holidayForStaff: !holidayForStudents,
          }),
          201,
          'holiday',
        );
      }
      const { data } = await home(`?studentId=${childA}`, parentA);
      expect((data.upcomingEvents as { title: string }[]).map((e) => e.title)).toEqual([
        'Winter break',
      ]);
    });

    it('sees a coming holiday of some classes only when the child is in one of them', async () => {
      const predefined = await kit.masters(admin, 'predefined-classes');
      for (const [title, code] of [
        ['Class 9 trip', 'C09'],
        ['Class 10 study leave', 'C10'],
      ] as const) {
        succeeded(
          await api('post', '/v1/events', owner.token, {
            title,
            startDate: '2026-11-24',
            endDate: '2026-11-24',
            durationLabel: '1 Day',
            scope: 2,
            institutionId: first,
            isHoliday: true,
            holidayType: 1,
            holidayForStudents: true,
            holidayPredefinedClassIds: [predefined.find((c) => c.code === code)!.id],
          }),
          201,
          'holiday',
        );
      }
      const { data } = await home(`?studentId=${childA}`, parentA);
      expect((data.upcomingEvents as { title: string }[]).map((e) => e.title)).toEqual([
        'Class 10 study leave',
      ]);
    });

    it('sees the days of the strip from the registers taken and the holidays, oldest first', async () => {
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
      const { data } = await home(`?studentId=${childB}`, parentB);
      expect(data.attendanceCard).toMatchObject({
        todayStatus: 'absent',
        recentDays: [{ date: TODAY, status: 'absent' }],
      });
      // A child whose class has not taken a register has no dot, not an "absent" one.
      expect((await home(`?studentId=${childA}`, parentA)).data.attendanceCard).toMatchObject({
        recentDays: [],
      });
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
