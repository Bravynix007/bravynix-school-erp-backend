import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { BackgroundMailer } from '../../src/platform/identity/index.js';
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
import { SchoolKit, succeeded, type SchoolStudent } from '../support/school-kit.js';
import { signInMobile } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const TEACHER = 4;
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const MISSING = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';

const parentEmail = () => `${Math.random().toString(36).slice(2)}@parent.test`;
const guardianOf = (email: string) => ({
  firstName: 'Ravi',
  relation: 1,
  phone: { countryCode: '91', number: '9845012345' },
  email,
  isPrimary: true,
  isEmergencyContact: true,
});

interface Reported {
  id: string;
  reportStatus: number;
  createdAt: string;
}
interface ReportBody {
  id: string;
  version: number;
  reason: number;
  comment: string | null;
  reportedAnswer: string | null;
  reportStatus: number;
  resolutionNote: string | null;
  chatPurgedAt: string | null;
  institution: { id: string; name: string };
  society?: { id: string; name: string };
  chatCopy?: { sender: string; content: string }[] | null;
}

/** AI-04 to AI-06 and PLT-34 to PLT-36 (API design 10.25, 10.28): reporting an answer and settling the report. */
describe('AI reports (PRD 7.15)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let runner: JobRunner;
  let societyId: string;
  let institutionId: string;
  let otherInstitutionId: string;
  let owner: SignedInPerson;
  let admin: SignedInPerson;
  let otherAdmin: SignedInPerson;
  let teacherToken: string;
  let platformToken: string;
  let asha: SchoolStudent;
  let bala: SchoolStudent;
  let parentToken: string;
  let sibling: string;

  const drain = async () => {
    while (await runner.runNext()) {
      // the worker drains the queue
    }
  };
  /** Asks the assistant and answers the ids of the question and its answer. */
  const asked = async (
    studentId: string,
    token = parentToken,
    message = 'How is my attendance?',
  ) => {
    const res = await request(t.app.getHttpServer())
      .post('/v1/ai/messages')
      .set('Authorization', `Bearer ${token}`)
      .send({ studentId, message });
    expect(res.status).toBe(200);
    // The next question comes after this answer, as it does for a person.
    t.clock.advance(5000);
    const done = res.text
      .split('\n\n')
      .find((block) => block.startsWith('event: done'))!
      .split('\n')[1]!;
    const data = JSON.parse(done.slice('data: '.length)) as {
      question: { id: string };
      answer: { id: string };
    };
    return { questionId: data.question.id, answerId: data.answer.id };
  };
  const report = (body: object, token = parentToken) => api('post', '/v1/ai/reports', token, body);
  const reported = async (studentId = asha.id, token = parentToken, reason = 1) => {
    const { answerId } = await asked(studentId, token);
    const res = await report({ studentId, messageId: answerId, reason }, token);
    return succeeded(res, 201, 'report').body.data as unknown as Reported;
  };
  const inbox = async (token: string) =>
    (
      await Promise.all(
        [1, 2, 3, 4].map((tab) =>
          api('get', `/v1/notifications?tab=${tab.toString()}&limit=100`, token),
        ),
      )
    ).flatMap(
      (res) =>
        res.body.data as unknown as {
          title: string;
          target: { type: number; id: string } | null;
        }[],
    );
  const notices = async (token: string) =>
    (await inbox(token)).filter((item) => item.title === 'Assistant answer reported');
  const platformGet = (id: string) => api('get', `/v1/platform/ai-reports/${id}`, platformToken);
  const move = (id: string, body: object) =>
    api('post', `/v1/platform/ai-reports/${id}/status`, platformToken, body);
  const dashboard = async () =>
    (
      succeeded(await api('get', '/v1/platform/dashboard', platformToken), 200, 'dashboard').body
        .data as unknown as { openAiReports: number }
    ).openAiReports;
  const stored = () =>
    database.transaction(
      { personId: superAdmin.id, roleCode: 1 },
      async (tx) =>
        (
          await sql<{ id: string; chat_copy: unknown; reported_answer: string | null }>`
          select id, chat_copy, reported_answer from ai_reports where institution_id = ${institutionId}
          order by created_at, id
        `.execute(tx)
        ).rows,
    );

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    await sql`select maintenance.ensure_ai_chat_partitions(${TODAY}::date, 2)`.execute(ownerDb);
    await sql`select maintenance.ensure_ai_usage_event_partitions(${`${TODAY.slice(0, 7)}-01`}::date, 1)`.execute(
      ownerDb,
    );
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
    await sql`select maintenance.drop_ai_chat_partitions_before((now() at time zone 'Asia/Kolkata')::date)`.execute(
      ownerDb,
    );
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    t.clock.set(new Date());
    t.email.clear();
    await clearLoginState(ownerDb);
    platformToken = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(platformToken, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    const predefinedClass = (await kit.masters(platformToken, 'predefined-classes')).find(
      (c) => c.code === 'C10',
    )!.id;
    const predefinedSection = (await kit.masters(platformToken, 'predefined-sections')).find(
      (s) => s.code === 'A',
    )!.id;
    societyId = await kit.society(platformToken);
    owner = await fixtures.owner(societyId);
    institutionId = await kit.institution(owner.token, categoryId);
    otherInstitutionId = await kit.institution(owner.token, categoryId);
    const year = await kit.year(owner.token, institutionId);
    const classId = await kit.klass(owner.token, institutionId, predefinedClass);
    const sectionId = await kit.section(owner.token, classId, predefinedSection);
    admin = await fixtures.institutionAdmin(societyId, [institutionId]);
    otherAdmin = await fixtures.institutionAdmin(societyId, [otherInstitutionId]);
    const teacher = await kit.staff(owner.token, institutionId, categoryId, {
      firstName: 'Anna',
      lastName: 'Rao',
    });
    teacherToken = await kit.actingAs(teacher.person.email, TEACHER, societyId);
    const emails = [parentEmail(), parentEmail()];
    const child = (email: string, name: string) =>
      kit.student(
        owner.token,
        institutionId,
        { academicYearId: year, classId, sectionId },
        { firstName: name, lastName: 'Menon', guardians: [guardianOf(email)] },
      );
    asha = await child(emails[0]!, 'Asha');
    bala = await child(emails[1]!, 'Bala');
    parentToken = (await signInMobile(t, emails[0]!)).accessToken;
    sibling = (await signInMobile(t, emails[1]!)).accessToken;
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('AI-04 report an answer', () => {
    it('keeps the chat up to the answer, and tells the Owners and Admins in scope and every Super Admin', async () => {
      const first = await asked(asha.id, parentToken, 'How is my attendance?');
      const second = await asked(asha.id, parentToken, 'And my marks?');
      const res = await report({
        studentId: asha.id,
        messageId: first.answerId,
        reason: 2,
        comment: 'It sounded unsure',
      });
      const body = succeeded(res, 201, 'report').body.data as unknown as Reported;
      expect(body).toMatchObject({ reportStatus: 1 });
      expect(new Date(body.createdAt).getTime()).not.toBeNaN();
      // The chat is copied up to the reported answer only: the later question and answer are not in it.
      const [row] = await stored();
      expect(row!.reported_answer).toBe('Your attendance is looking good this month.');
      expect(row!.chat_copy).toEqual([
        expect.objectContaining({
          id: first.questionId,
          sender: 'user',
          content: 'How is my attendance?',
        }),
        expect.objectContaining({ id: first.answerId, sender: 'assistant' }),
      ]);
      expect(JSON.stringify(row!.chat_copy)).not.toContain(second.answerId);

      await drain();
      for (const person of [owner, admin]) {
        const [notice] = await notices(person.token);
        expect(notice!.target).toMatchObject({ type: 10, id: body.id });
      }
      // An Admin of another Institution of the Society is not told, nor is the teacher.
      expect(await notices(otherAdmin.token)).toHaveLength(0);
      expect(await notices(teacherToken)).toHaveLength(0);

      // Every Super Admin has an email that names the reason and the school and holds no chat.
      await t.app.get(BackgroundMailer).flush();
      const mails = t.email.all().filter((mail) => mail.template === 'ai-report-new');
      expect(mails.map((mail) => mail.to).toSorted()).toEqual([
        personaByKey('SA1').email,
        personaByKey('SA2').email,
      ]);
      expect(mails[0]!.text).toContain('Suspicious or unsafe');
      expect(mails[0]!.text).not.toContain('attendance');
    });

    it('refuses what cannot be reported', async () => {
      const { answerId, questionId } = await asked(asha.id);
      const cases: [string, object, number, string][] = [
        ['a missing studentId', { messageId: answerId, reason: 1 }, 400, 'VALIDATION_FAILED'],
        [
          'an unknown reason',
          { studentId: asha.id, messageId: answerId, reason: 4 },
          400,
          'VALIDATION_FAILED',
        ],
        [
          'Other without a comment',
          { studentId: asha.id, messageId: answerId, reason: 3 },
          400,
          'VALIDATION_FAILED',
        ],
        [
          'a null comment',
          { studentId: asha.id, messageId: answerId, reason: 3, comment: null },
          400,
          'VALIDATION_FAILED',
        ],
        [
          'a blank comment',
          { studentId: asha.id, messageId: answerId, reason: 3, comment: '  ' },
          400,
          'VALIDATION_FAILED',
        ],
        [
          'a comment over 1000 characters',
          { studentId: asha.id, messageId: answerId, reason: 1, comment: 'x'.repeat(1001) },
          400,
          'VALIDATION_FAILED',
        ],
        [
          'a message that is not there',
          { studentId: asha.id, messageId: MISSING, reason: 1 },
          404,
          'NOT_FOUND',
        ],
        [
          'the parent’s own question',
          { studentId: asha.id, messageId: questionId, reason: 1 },
          404,
          'NOT_FOUND',
        ],
        [
          'another family’s child',
          { studentId: bala.id, messageId: answerId, reason: 1 },
          404,
          'NOT_FOUND',
        ],
      ];
      for (const [name, body, status, code] of cases) {
        const res = await report(body);
        expect([name, res.status, res.body.code]).toEqual([name, status, code]);
      }
      expect(await stored()).toEqual([]);
    });

    it('does not let another guardian report an answer from a chat that is not theirs', async () => {
      const { answerId } = await asked(asha.id);
      const res = await report({ studentId: bala.id, messageId: answerId, reason: 1 }, sibling);
      expect([res.status, res.body.code]).toEqual([404, 'NOT_FOUND']);
    });

    it('accepts Other with a comment and refuses a second report of the same answer with 409 ALREADY_REPORTED', async () => {
      const { answerId } = await asked(asha.id);
      const body = {
        studentId: asha.id,
        messageId: answerId,
        reason: 3,
        comment: 'Not about school',
      };
      expect((await report(body)).status).toBe(201);
      const again = await report(body);
      expect([again.status, again.body.code]).toEqual([409, 'ALREADY_REPORTED']);
      expect(await stored()).toHaveLength(1);
    });

    it('lets only a parent report', async () => {
      const { answerId } = await asked(asha.id);
      for (const token of [owner.token, admin.token, teacherToken, platformToken]) {
        const res = await report({ studentId: asha.id, messageId: answerId, reason: 1 }, token);
        expect(res.status).toBe(403);
      }
    });
  });

  describe('AI-05 and AI-06 the reports in scope', () => {
    it('shows an Owner and an Admin the report without the chat copy, and nobody else', async () => {
      const made = await reported(asha.id, parentToken, 2);
      for (const person of [owner, admin]) {
        const list = await api('get', '/v1/ai-reports', person.token);
        const items = succeeded(list, 200, 'list').body.data as unknown as ReportBody[];
        expect(items.map((item) => item.id)).toEqual([made.id]);
        expect(items[0]).toMatchObject({
          reason: 2,
          reportStatus: 1,
          reportedAnswer: 'Your attendance is looking good this month.',
          institution: { id: institutionId },
        });
        const one = await api('get', `/v1/ai-reports/${made.id}`, person.token);
        expect(succeeded(one, 200, 'get').body.data).toMatchObject({ id: made.id });
        for (const body of [JSON.stringify(list.body), JSON.stringify(one.body)]) {
          expect(body).not.toContain('chatCopy');
          expect(body).not.toContain('chat_copy');
          expect(body).not.toContain('How is my attendance?');
        }
      }
      // The Admin of another Institution sees none of it; for them it does not exist.
      expect(
        succeeded(await api('get', '/v1/ai-reports', otherAdmin.token), 200, 'list').body
          .data as unknown as unknown[],
      ).toEqual([]);
      expect((await api('get', `/v1/ai-reports/${made.id}`, otherAdmin.token)).status).toBe(404);
      expect(
        (await api('get', `/v1/ai-reports?institutionId=${institutionId}`, otherAdmin.token))
          .status,
      ).toBe(404);
      // Parents, teachers and Super Admin have no part in these two.
      for (const token of [parentToken, teacherToken, platformToken]) {
        expect((await api('get', '/v1/ai-reports', token)).status).toBe(403);
        expect((await api('get', `/v1/ai-reports/${made.id}`, token)).status).toBe(403);
      }
    });

    it('filters by status and pages by cursor, newest first', async () => {
      const ids = [await reported(), await reported(), await reported()].map((r) => r.id);
      const first = await api('get', '/v1/ai-reports?limit=2', owner.token);
      expect(first.body.meta!).toMatchObject({ limit: 2, hasMore: true });
      const second = await api(
        'get',
        `/v1/ai-reports?limit=2&cursor=${first.body.meta!.nextCursor as string}`,
        owner.token,
      );
      const seen = [
        ...(first.body.data as unknown as ReportBody[]),
        ...(second.body.data as unknown as ReportBody[]),
      ];
      expect(seen.map((r) => r.id)).toEqual(ids.toReversed());
      expect(second.body.meta!).toMatchObject({ hasMore: false, nextCursor: null });
      // A cursor made for other filters is refused.
      const stale = await api(
        'get',
        `/v1/ai-reports?limit=2&reportStatus=2&cursor=${first.body.meta!.nextCursor as string}`,
        owner.token,
      );
      expect([stale.status, stale.body.code]).toEqual([400, 'CURSOR_INVALID']);
      await move(ids[0]!, { version: 1, reportStatus: 2 });
      const inReview = await api('get', '/v1/ai-reports?reportStatus=2', owner.token);
      expect((inReview.body.data as unknown as ReportBody[]).map((r) => r.id)).toEqual([ids[0]]);
    });
  });

  describe('PLT-34 to PLT-36 Super Admin settles the report', () => {
    it('lists every report with its Society, and opens one with the chat copy', async () => {
      const made = await reported(asha.id, parentToken, 1);
      const list = await api(
        'get',
        `/v1/platform/ai-reports?societyId=${societyId}`,
        platformToken,
      );
      const [item] = succeeded(list, 200, 'list').body.data as unknown as ReportBody[];
      expect(item).toMatchObject({
        id: made.id,
        society: { id: societyId },
        institution: { id: institutionId },
      });
      // The list leaves the chat to the detail.
      expect(JSON.stringify(list.body)).not.toContain('chatCopy');
      const detail = succeeded(await platformGet(made.id), 200, 'detail').body
        .data as unknown as ReportBody;
      expect(detail.chatCopy?.map((m) => m.sender)).toEqual(['user', 'assistant']);
      expect(detail.chatCopy?.[0]?.content).toBe('How is my attendance?');
      expect((await platformGet(MISSING)).status).toBe(404);
      // Only Super Admin reads the chat.
      for (const token of [owner.token, admin.token, parentToken, teacherToken]) {
        expect((await api('get', '/v1/platform/ai-reports', token)).status).toBe(403);
        expect((await api('get', `/v1/platform/ai-reports/${made.id}`, token)).status).toBe(403);
      }
    });

    it('moves a report to In review, then resolves it with a note, which clears the chat and the answer', async () => {
      const made = await reported();
      const review = await move(made.id, { version: 1, reportStatus: 2 });
      expect(succeeded(review, 200, 'review').body.data).toMatchObject({
        reportStatus: 2,
        version: 2,
      });
      const noNote = await move(made.id, { version: 2, reportStatus: 3 });
      expect([noNote.status, noNote.body.code]).toEqual([400, 'VALIDATION_FAILED']);
      const nullNote = await move(made.id, { version: 2, reportStatus: 3, resolutionNote: null });
      expect([nullNote.status, nullNote.body.code]).toEqual([400, 'VALIDATION_FAILED']);
      const stale = await move(made.id, { version: 1, reportStatus: 3, resolutionNote: 'Fixed' });
      expect([stale.status, stale.body.code]).toEqual([409, 'VERSION_CONFLICT']);
      const resolved = await move(made.id, {
        version: 2,
        reportStatus: 3,
        resolutionNote: 'Prompt tightened',
      });
      const body = succeeded(resolved, 200, 'resolve').body.data as unknown as ReportBody;
      expect(body).toMatchObject({
        reportStatus: 3,
        resolutionNote: 'Prompt tightened',
        reportedAnswer: null,
        chatCopy: null,
      });
      expect(body.chatPurgedAt).not.toBeNull();
      const [row] = await stored();
      expect(row).toMatchObject({ chat_copy: null, reported_answer: null });
      // Resolved is final.
      for (const reportStatus of [2, 3]) {
        const again = await move(made.id, {
          version: 3,
          reportStatus,
          ...(reportStatus === 3 ? { resolutionNote: 'x' } : {}),
        });
        expect([again.status, again.body.code]).toEqual([409, 'INVALID_STATE']);
      }
      // The Owner now reads the report without the answer, and with the note.
      const seen = (await api('get', `/v1/ai-reports/${made.id}`, owner.token)).body
        .data as unknown as ReportBody;
      expect(seen).toMatchObject({
        reportStatus: 3,
        reportedAnswer: null,
        resolutionNote: 'Prompt tightened',
      });
    });

    it('can resolve a New report at once, and allows no note for In review', async () => {
      const made = await reported();
      const withNote = await move(made.id, {
        version: 1,
        reportStatus: 2,
        resolutionNote: 'looking',
      });
      expect([withNote.status, withNote.body.code]).toEqual([400, 'VALIDATION_FAILED']);
      expect((await move(made.id, { version: 1, reportStatus: 1 })).status).toBe(400);
      expect(
        (await move(made.id, { version: 1, reportStatus: 3, resolutionNote: 'Answer was right' }))
          .status,
      ).toBe(200);
    });

    it('makes a move wait for another that holds the report, and then answers 409 to the stale one', async () => {
      const made = await reported();
      let release!: () => void;
      const open = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked!: () => void;
      const taken = new Promise<void>((resolve) => {
        locked = resolve;
      });
      // Another screen's move is half done: the row is changed (version 2) and not yet committed.
      const holder = ownerDb.transaction().execute(async (tx) => {
        await sql`select set_config('app.role_code', '1', true)`.execute(tx);
        await sql`update ai_reports set report_status = 2 where id = ${made.id}`.execute(tx);
        locked();
        await open;
      });
      await taken;
      const pending = move(made.id, { version: 1, reportStatus: 3, resolutionNote: 'Too late' });
      await new Promise((resolve) => setTimeout(resolve, 500));
      release();
      await holder;
      const res = await pending;
      expect([res.status, res.body.code]).toEqual([409, 'VERSION_CONFLICT']);
      const [row] = await stored();
      expect(row!.reported_answer).not.toBeNull();
    });

    it('moves the version of a report and of an Institution’s AI settings with every change', async () => {
      const made = await reported();
      const versions = () =>
        ownerDb.transaction().execute(async (tx) => {
          await sql`select set_config('app.role_code', '1', true)`.execute(tx);
          const reportRow = await sql<{
            version: number;
          }>`select version from ai_reports where id = ${made.id}`.execute(tx);
          const settings = await sql<{
            version: number;
          }>`select version from ai_institution_settings where institution_id = ${institutionId}`.execute(
            tx,
          );
          return [reportRow.rows[0]!.version, settings.rows[0]?.version];
        });
      await ownerDb.transaction().execute(async (tx) => {
        await sql`select set_config('app.role_code', '1', true)`.execute(tx);
        await sql`insert into ai_institution_settings (institution_id, society_id) values (${institutionId}, ${societyId})`.execute(
          tx,
        );
      });
      expect(await versions()).toEqual([1, 1]);
      await ownerDb.transaction().execute(async (tx) => {
        await sql`select set_config('app.role_code', '1', true)`.execute(tx);
        await sql`update ai_reports set report_status = 2 where id = ${made.id}`.execute(tx);
        await sql`update ai_institution_settings set monthly_question_cap = 7 where institution_id = ${institutionId}`.execute(
          tx,
        );
      });
      expect(await versions()).toEqual([2, 2]);
    });

    it('tells every active Super Admin by email, and none whose grant was revoked', async () => {
      const sa2 = personaByKey('SA2');
      const setRevoked = (revoked: boolean) =>
        ownerDb.transaction().execute(async (tx) => {
          await sql`select set_config('app.role_code', '1', true)`.execute(tx);
          await sql`update role_assignments set revoked_at = ${revoked ? new Date() : null}
            where user_id = ${sa2.id} and role_code = 1`.execute(tx);
        });
      await setRevoked(true);
      try {
        await reported();
        await t.app.get(BackgroundMailer).flush();
        const mails = t.email.all().filter((mail) => mail.template === 'ai-report-new');
        expect(mails.map((mail) => mail.to)).toEqual([superAdmin.email]);
      } finally {
        await setRevoked(false);
      }
    });

    it('lets only Super Admin move a report', async () => {
      const made = await reported();
      for (const token of [owner.token, admin.token, parentToken, teacherToken]) {
        const res = await api('post', `/v1/platform/ai-reports/${made.id}/status`, token, {
          version: 1,
          reportStatus: 3,
          resolutionNote: 'x',
        });
        expect(res.status).toBe(403);
      }
      expect(((await platformGet(made.id)).body.data as unknown as ReportBody).reportStatus).toBe(
        1,
      );
    });

    it('audits the change with the Society and Institution, and keeps no answer or chat in it', async () => {
      const made = await reported();
      await move(made.id, { version: 1, reportStatus: 3, resolutionNote: 'Fine' });
      const entries = await readAuditRows<{
        action: string;
        society_id: string;
        institution_id: string;
        old_values: Record<string, unknown> | null;
        new_values: Record<string, unknown> | null;
      }>(ownerDb, sql`entity_id = ${made.id}`);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        action: 'ai_report.change_status',
        society_id: societyId,
        institution_id: institutionId,
        old_values: { report_status: 1 },
        new_values: { report_status: 3, resolution_note: 'Fine' },
      });
      expect(JSON.stringify(entries[0])).not.toContain('attendance');
    });

    it('counts the open reports on the dashboard', async () => {
      const before = await dashboard();
      const one = await reported();
      const two = await reported();
      expect(await dashboard()).toBe(before + 2);
      await move(one.id, { version: 1, reportStatus: 2 });
      expect(await dashboard()).toBe(before + 2);
      await move(two.id, { version: 1, reportStatus: 3, resolutionNote: 'Fine' });
      expect(await dashboard()).toBe(before + 1);
    });
  });
});
