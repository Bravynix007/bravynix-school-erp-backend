import { Kysely, PostgresDialect, sql } from 'kysely';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit, succeeded, type SchoolStudent } from '../support/school-kit.js';
import { signInMobile } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const TEACHER = 4;
const PARENT = 5;
/** A Tuesday inside the academic year the tests make (June to March). */
const TODAY = '2026-11-17';
const YESTERDAY = '2026-11-16';
const GENERAL = [
  'How is my attendance this month?',
  'What homework do I have?',
  'Which subject needs more practice?',
  'What is on my timetable today?',
];

const parentEmail = () => `${Math.random().toString(36).slice(2)}@parent.test`;
const guardianOf = (email: string) => ({
  firstName: 'Ravi',
  relation: 1,
  phone: { countryCode: '91', number: '9845012345' },
  email,
  isPrimary: true,
  isEmergencyContact: true,
});
const categories = (...rows: [string, string][]) =>
  rows.map(([categoryName, amount], displayOrder) => ({ categoryName, amount, displayOrder }));

interface Conversation {
  date: string;
  messages: { id: string; sender: string; content: string; createdAt: string }[];
  dailyLimit: number;
  remainingToday: number;
}

/** AI-01 and AI-02 (API design 10.23a): today's chat of a parent about their child, and the questions to tap. */
describe('the AI assistant reads (PRD 7.15)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let societyId: string;
  let institutionId: string;
  let year: string;
  let classId: string;
  let owner: SignedInPerson;
  let teacherToken: string;
  let asha: SchoolStudent;
  let bala: SchoolStudent;
  let parentToken: string;
  let otherToken: string;
  let parentPerson: string;
  let emailOfA: string;
  let sectionId: string;
  let ownerPerson: string;

  /** What a parent's request carries: the person and the child, and no Society (ChildAccess). */
  const asParent = (childId: string) => ({
    personId: parentPerson,
    roleCode: PARENT,
    childIds: [childId],
  });
  const asOwner = () => ({
    societyId,
    institutionIds: [institutionId],
    roleCode: 2,
    personId: ownerPerson,
  });
  const say = (studentId: string, sender: number, content: string, at: string, chatDate = TODAY) =>
    database.transaction(asParent(studentId), (tx) =>
      sql`insert into ai_chat_messages (chat_date, created_at, society_id, institution_id, student_id,
              user_id, sender, content)
            values (${chatDate}, ${at}, ${societyId}, ${institutionId}, ${studentId}, ${parentPerson},
              ${sender}, ${content})`.execute(tx),
    );
  /** An answered question of a guardian, as AI-03 writes it: the usage log is what the daily limit counts. */
  const answered = (studentId: string, at: string, guardian = parentPerson) =>
    database.transaction({ ...asParent(studentId), personId: guardian }, (tx) =>
      sql`select ai_record_call(${studentId}, ${at.slice(0, 10)}::date, 'gemini-2.5-flash', 1::smallint,
              10, 5, 0, 1::smallint, ${at}::timestamptz)`.execute(tx),
    );
  const today = async (studentId: string, token: string) => {
    const res = await api('get', `/v1/ai/conversations/today?studentId=${studentId}`, token);
    return succeeded(res, 200, 'today').body.data as unknown as Conversation;
  };
  const suggestions = async (studentId: string, token = parentToken) => {
    const res = await api('get', `/v1/ai/suggestions?studentId=${studentId}`, token);
    return succeeded(res, 200, 'suggestions').body.data as unknown as { suggestions: string[] };
  };
  const structure = async (instalments: { instalmentNo: number; dueDate: string }[]) =>
    succeeded(
      await api('post', '/v1/fee-structures', owner.token, {
        institutionId,
        academicYearId: year,
        classId,
        applyTo: 1,
        categories: categories(['Tuition', '30000.00']),
        instalments,
      }),
      201,
      'fee structure',
    );

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    await sql`select maintenance.ensure_ai_chat_partitions(date '2026-11-16', 3)`.execute(ownerDb);
    await sql`select maintenance.ensure_ai_usage_event_partitions(date '2026-11-01', 0)`.execute(
      ownerDb,
    );
    t = await createTestApp({ imports: [FixtureModule] });
    database = t.app.get(DatabaseService);
    fixtures = new PlatformFixtures(t, ownerDb);
    api = apiCaller(t);
    kit = new SchoolKit(t, api);
  });

  afterAll(async () => {
    // The days of the test clock are in the past: leave no partition behind for the midnight drop to count.
    await sql`select maintenance.drop_ai_chat_partitions_before((now() at time zone 'Asia/Kolkata')::date)`.execute(
      ownerDb,
    );
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    t.clock.set(`${TODAY}T05:00:00.000Z`);
    await clearLoginState(ownerDb);
    const admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    const predefinedClass = (await kit.masters(admin, 'predefined-classes')).find(
      (c) => c.code === 'C10',
    )!.id;
    const predefinedSection = (await kit.masters(admin, 'predefined-sections')).find(
      (s) => s.code === 'A',
    )!.id;
    societyId = await kit.society(admin);
    owner = await fixtures.owner(societyId);
    ownerPerson = owner.person;
    institutionId = await kit.institution(owner.token, categoryId);
    year = await kit.year(owner.token, institutionId);
    classId = await kit.klass(owner.token, institutionId, predefinedClass);
    sectionId = await kit.section(owner.token, classId, predefinedSection);
    const teacher = await kit.staff(owner.token, institutionId, categoryId, {
      firstName: 'Anna',
      lastName: 'Rao',
    });
    teacherToken = await kit.actingAs(teacher.person.email, TEACHER, societyId);
    const emails = [parentEmail(), parentEmail()];
    emailOfA = emails[0]!;
    const child = (email: string, name: string) =>
      kit.student(
        owner.token,
        institutionId,
        { academicYearId: year, classId, sectionId },
        { firstName: name, guardians: [guardianOf(email)] },
      );
    asha = await child(emails[0]!, 'Asha');
    bala = await child(emails[1]!, 'Bala');
    parentToken = (await signInMobile(t, emails[0]!)).accessToken;
    otherToken = (await signInMobile(t, emails[1]!)).accessToken;
    parentPerson = (
      await sql<{ id: string }>`select id from users where email = ${emails[0]!}`.execute(ownerDb)
    ).rows[0]!.id;
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('AI-01 today’s chat', () => {
    it('is empty with the whole daily limit before the first question', async () => {
      expect(await today(asha.id, parentToken)).toEqual({
        date: TODAY,
        messages: [],
        dailyLimit: 20,
        remainingToday: 20,
      });
    });

    it('lists today’s messages oldest first, leaves out yesterday’s and counts only the questions', async () => {
      await say(asha.id, 1, 'Old question', `${YESTERDAY}T10:00:00Z`, YESTERDAY);
      await answered(asha.id, `${YESTERDAY}T10:00:00Z`);
      await say(asha.id, 2, 'Second, the answer.', `${TODAY}T04:00:02Z`);
      await say(asha.id, 1, 'First, the question?', `${TODAY}T04:00:01Z`);
      await answered(asha.id, `${TODAY}T04:00:01Z`);
      const chat = await today(asha.id, parentToken);
      expect(chat.messages.map((m) => [m.sender, m.content])).toEqual([
        ['user', 'First, the question?'],
        ['assistant', 'Second, the answer.'],
      ]);
      expect(chat.messages[0]!.createdAt).toBe(`${TODAY}T04:00:01.000Z`);
      expect(chat.remainingToday).toBe(19);
    });

    it('counts the child’s questions over every guardian, and starts again at midnight India time', async () => {
      await say(asha.id, 1, 'A question', `${TODAY}T04:00:01Z`);
      await answered(asha.id, `${TODAY}T04:00:01Z`);
      // A second guardian asked two more about the same child: the limit is the child's, not the account's.
      await answered(asha.id, `${TODAY}T04:10:00Z`, ownerPerson);
      await answered(asha.id, `${TODAY}T04:20:00Z`, ownerPerson);
      const same = await today(asha.id, parentToken);
      expect(same.messages).toHaveLength(1);
      expect(same.remainingToday).toBe(17);
      t.clock.set(`${TODAY}T18:45:00.000Z`);
      // The phone signs in again, as its session has run out by the next morning.
      const chat = await today(asha.id, (await signInMobile(t, emailOfA)).accessToken);
      expect(chat.date).toBe('2026-11-18');
      expect(chat.messages).toEqual([]);
      expect(chat.remainingToday).toBe(20);
    });

    it('keeps a parent to their own child and to the roles of the app', async () => {
      expect(
        (await api('get', `/v1/ai/conversations/today?studentId=${bala.id}`, parentToken)).status,
      ).toBe(404);
      for (const token of [teacherToken, owner.token]) {
        const res = await api('get', `/v1/ai/conversations/today?studentId=${asha.id}`, token);
        expect([res.status, res.body.code]).toEqual([403, 'FORBIDDEN']);
      }
      expect((await api('get', `/v1/ai/conversations/today?studentId=${asha.id}`, '')).status).toBe(
        401,
      );
    });

    it('asks for the child and refuses what is no ID', async () => {
      const missing = await api('get', '/v1/ai/conversations/today', parentToken);
      expect(missing.status).toBe(400);
      const bad = await api('get', '/v1/ai/conversations/today?studentId=nope', parentToken);
      expect(bad.status).toBe(400);
    });

    it('stops a blocked child with 403 CHILD_ACCESS_BLOCKED', async () => {
      succeeded(await api('post', `/v1/students/${asha.id}/block`, owner.token, {}), 200, 'block');
      const res = await api('get', `/v1/ai/conversations/today?studentId=${asha.id}`, parentToken);
      expect([res.status, res.body.code]).toEqual([403, 'CHILD_ACCESS_BLOCKED']);
    });

    it('shows a parent nothing of another account’s chat about the same child', async () => {
      await say(asha.id, 1, 'Mine', `${TODAY}T04:00:01Z`);
      const seen = await database.transaction(
        { ...asParent(asha.id), personId: ownerPerson },
        (tx) =>
          sql<{
            n: string;
          }>`select count(*)::text as n from ai_chat_messages where student_id = ${asha.id}`.execute(
            tx,
          ),
      );
      expect(seen.rows[0]!.n).toBe('0');
      expect((await today(bala.id, otherToken)).messages).toEqual([]);
    });
  });

  describe('AI-02 suggested questions', () => {
    it('gives only general questions when nothing is due and no exam is near', async () => {
      const { suggestions: asked } = await suggestions(asha.id);
      expect(asked.length).toBeGreaterThanOrEqual(1);
      expect(asked.length).toBeLessThanOrEqual(3);
      expect(asked.every((q) => GENERAL.includes(q))).toBe(true);
    });

    it('adds the fee question when an instalment is overdue', async () => {
      await structure([
        { instalmentNo: 1, dueDate: '2026-10-10' },
        { instalmentNo: 2, dueDate: '2026-12-15' },
      ]);
      const { suggestions: asked } = await suggestions(asha.id);
      expect(asked).toContain('When is my next fee due?');
      expect(asked.some((q) => GENERAL.includes(q))).toBe(true);
      expect(asked.length).toBeLessThanOrEqual(3);
    });

    it('leaves the fee question out when the next instalment is far off', async () => {
      await structure([{ instalmentNo: 1, dueDate: '2026-12-30' }]);
      expect(await suggestions(asha.id)).not.toEqual(
        expect.objectContaining({
          suggestions: expect.arrayContaining(['When is my next fee due?']),
        }),
      );
    });

    it('adds the exam question when a published datesheet has an exam within a week', async () => {
      const exam = succeeded(
        await api('post', '/v1/exams', owner.token, {
          institutionId,
          name: 'Unit Test 2',
          examType: 1,
          startDate: '2026-11-20',
          endDate: '2026-11-24',
        }),
        201,
        'exam',
      ).body.data as unknown as { id: string };
      expect((await suggestions(asha.id)).suggestions).not.toContain('When is my next exam?');
      await database.transaction(asOwner(), (tx) =>
        sql`update exams set datesheet_published_at = now(), datesheet_published_by = ${ownerPerson}
              where id = ${exam.id}`.execute(tx),
      );
      expect((await suggestions(asha.id)).suggestions).toContain('When is my next exam?');
    });

    it('keeps a parent to their own child and to the roles of the app', async () => {
      expect(
        (await api('get', `/v1/ai/suggestions?studentId=${bala.id}`, parentToken)).status,
      ).toBe(404);
      const res = await api('get', `/v1/ai/suggestions?studentId=${asha.id}`, teacherToken);
      expect([res.status, res.body.code]).toEqual([403, 'FORBIDDEN']);
    });
  });
});
