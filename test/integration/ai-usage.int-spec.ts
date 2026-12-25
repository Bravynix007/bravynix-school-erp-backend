import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { addDays } from '../../src/common/time/calendar-days.js';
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
import { SchoolKit, succeeded, type SchoolStudent } from '../support/school-kit.js';
import { signInMobile } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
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

interface UsageRow {
  institutionId: string;
  institutionName: string;
  societyId: string;
  societyName: string;
  aiEnabled: boolean;
  monthlyQuestionCap: number | null;
  effectiveCap: number;
  questionsToday: number;
  questionsThisMonth: number;
  inputTokensThisMonth: number;
  outputTokensThisMonth: number;
  estimatedCostInr: string;
  costPerQuestionInr: string;
  costFromOwnUse: boolean;
  capUsedPercent: number;
  version: number;
}

/** PLT-46, PLT-47 and the cap notices (API design 10.28a; PRD 7.15): what each school uses and what Super Admin allows. */
describe('AI usage and caps (PRD 7.15)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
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
  let platformToken: string;
  let asha: SchoolStudent;
  let parentToken: string;

  const drain = async () => {
    while (await runner.runNext()) {
      // the worker drains the queue
    }
  };
  const ask = async (message = 'How is my attendance?') => {
    const res = await request(t.app.getHttpServer())
      .post('/v1/ai/messages')
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ studentId: asha.id, message });
    // The next question comes after this answer, as it does for a person.
    t.clock.advance(5000);
    return res;
  };
  const patch = (id: string, body: object, token = platformToken) =>
    api('patch', `/v1/platform/institutions/${id}/ai-settings`, token, body);
  const usage = (query = '') =>
    api('get', `/v1/platform/ai-usage?societyId=${societyId}${query}`, platformToken);
  const rowOf = async (id: string, query = '') => {
    const res = succeeded(await usage(query), 200, 'usage');
    return (res.body.data as unknown as UsageRow[]).find((row) => row.institutionId === id)!;
  };
  /**
   * Makes the day `daysAgo` before today the only use there is: `count` answers of the Institution at `costInr` rupees
   * each. Written past the policies, because only the call record writes this table and there is no partition for a
   * call months old; `add` keeps what is there.
   */
  const used = (daysAgo: number, count: number, costInr: number, add = false) =>
    ownerDb.transaction().execute(async (tx) => {
      await sql`alter table ai_usage_daily no force row level security`.execute(tx);
      if (!add) await sql`delete from ai_usage_daily`.execute(tx);
      await sql`
        insert into ai_usage_daily (usage_date, institution_id, society_id, question_count, estimated_cost_inr)
        values (${addDays(TODAY, -daysAgo)}, ${institutionId}, ${societyId}, ${count}, ${count * costInr})
        on conflict (usage_date, institution_id) do update set
          question_count = ai_usage_daily.question_count + excluded.question_count,
          estimated_cost_inr = ai_usage_daily.estimated_cost_inr + excluded.estimated_cost_inr
      `.execute(tx);
      await sql`alter table ai_usage_daily force row level security`.execute(tx);
    });
  const platform = async () =>
    (succeeded(await usage(), 200, 'usage').body.meta as unknown as { platform: object }).platform;
  const listed = async () =>
    (succeeded(await usage(), 200, 'usage').body.data as unknown as UsageRow[]).map(
      (row) => row.institutionId,
    );
  const setStatus = (table: 'institutions' | 'societies', id: string, status: number) =>
    ownerDb.transaction().execute(async (tx) => {
      await sql`select set_config('app.role_code', '1', true)`.execute(tx);
      await sql`update ${sql.table(table)} set status = ${status} where id = ${id}`.execute(tx);
    });
  const notices = async (token: string) =>
    (
      await Promise.all(
        [1, 2, 3, 4].map((tab) =>
          api('get', `/v1/notifications?tab=${tab.toString()}&limit=100`, token),
        ),
      )
    )
      .flatMap((res) => res.body.data as unknown as { title: string; target: unknown }[])
      .filter((item) => item.title.startsWith('Assistant'));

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
    const email = parentEmail();
    asha = await kit.student(
      owner.token,
      institutionId,
      { academicYearId: year, classId, sectionId },
      { firstName: 'Asha', lastName: 'Menon', guardians: [guardianOf(email)] },
    );
    parentToken = (await signInMobile(t, email)).accessToken;
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('PLT-46 usage of the month', () => {
    it('lists each Institution with its use, the default cap and the platform figures', async () => {
      await ask();
      await ask('And my marks?');
      const res = succeeded(await usage(), 200, 'usage');
      expect(res.body.meta).toMatchObject({
        page: 1,
        totalItems: 2,
        platform: { defaultMonthlyQuestionCap: 3000, paused: false, costFromOwnUse: false },
      });
      const rows = res.body.data as unknown as UsageRow[];
      // The Institution with the use comes first.
      expect(rows.map((row) => row.institutionId)).toEqual([institutionId, otherInstitutionId]);
      expect(rows[0]).toMatchObject({
        societyId,
        aiEnabled: true,
        monthlyQuestionCap: null,
        effectiveCap: 3000,
        questionsToday: 2,
        questionsThisMonth: 2,
        capUsedPercent: 0.1,
        costPerQuestionInr: '0.2328',
        costFromOwnUse: false,
        version: 1,
      });
      expect(rows[0]!.inputTokensThisMonth).toBeGreaterThan(0);
      expect(rows[0]!.outputTokensThisMonth).toBeGreaterThan(0);
      expect(rows[0]!.estimatedCostInr).toMatch(/^\d+\.\d{4}$/);
      expect(rows[1]).toMatchObject({
        questionsToday: 0,
        questionsThisMonth: 0,
        inputTokensThisMonth: 0,
        estimatedCostInr: '0.0000',
        capUsedPercent: 0,
      });
    });

    it('shows another month, filters by name and sorts by the share of the cap used', async () => {
      await ask();
      expect(await rowOf(institutionId, '&month=2020-01')).toMatchObject({
        questionsThisMonth: 0,
        // Today is today, whichever month is asked for.
        questionsToday: 1,
      });
      const society = (await rowOf(institutionId)).societyName;
      const named = async (q: string) =>
        (
          succeeded(await usage(`&q=${encodeURIComponent(q)}`), 200, 'usage').body
            .data as unknown as UsageRow[]
        ).length;
      expect(await named(society)).toBe(2);
      expect(await named('no such school anywhere')).toBe(0);
      // A smaller cap makes the same use a bigger share, so that Institution leads on `capUsedPercent`.
      succeeded(await patch(otherInstitutionId, { version: 1, monthlyQuestionCap: 0 }), 200, 'set');
      const byShare = succeeded(await usage('&sort=capUsedPercent'), 200, 'usage');
      expect((byShare.body.data as unknown as UsageRow[]).map((row) => row.institutionId)).toEqual([
        otherInstitutionId,
        institutionId,
      ]);
      expect((await rowOf(otherInstitutionId)).capUsedPercent).toBe(100);
    });

    it('sorts an Institution over its cap before one whose cap is zero', async () => {
      // Two answers against a cap of one is 200%; a cap of zero is 100%. Both are percent, so 200% leads.
      succeeded(await patch(institutionId, { version: 1, monthlyQuestionCap: 1 }), 200, 'set');
      succeeded(await patch(otherInstitutionId, { version: 1, monthlyQuestionCap: 0 }), 200, 'set');
      // Two answers are recorded as the parent's own call would record them.
      for (const at of [`${TODAY}T05:00:00Z`, `${TODAY}T05:00:05Z`]) {
        await t.app
          .get(DatabaseService)
          .transaction({ personId: owner.person, roleCode: 5, childIds: [asha.id] }, (tx) =>
            sql`select ai_record_call(${asha.id}, ${TODAY}::date, 'fake-model', 1::smallint, 1, 1, 0, 1::smallint, ${at}::timestamptz)`.execute(
              tx,
            ),
          );
      }
      const rows = succeeded(await usage('&sort=capUsedPercent'), 200, 'usage').body
        .data as unknown as UsageRow[];
      expect(rows.map((row) => [row.institutionId, row.capUsedPercent])).toEqual([
        [institutionId, 200],
        [otherInstitutionId, 100],
      ]);
    });

    it('prices a question from real use once there are 100, for a school and for all of them', async () => {
      await used(0, 99, 0.15);
      expect(await rowOf(institutionId)).toMatchObject({ costFromOwnUse: false });
      expect(await platform()).toMatchObject({ costFromOwnUse: false });
      await used(0, 1, 0.15, true);
      const own = { costPerQuestionInr: '0.1500', costFromOwnUse: true };
      expect(await rowOf(institutionId)).toMatchObject(own);
      expect(await platform()).toMatchObject(own);
      // The other school has asked nothing, so it is priced by a typical question.
      expect(await rowOf(otherInstitutionId)).toMatchObject({
        costPerQuestionInr: '0.2328',
        costFromOwnUse: false,
      });
    });

    it('averages the last 90 days, today included, whatever the month', async () => {
      // One day too old: neither the school’s price nor the platform’s is from real use.
      await used(90, 100, 5);
      const typical = { costPerQuestionInr: '0.2328', costFromOwnUse: false };
      expect(await rowOf(institutionId)).toMatchObject(typical);
      expect(await platform()).toMatchObject(typical);
      // The first day that counts, in an earlier month than this one.
      await used(89, 100, 0.3, true);
      const own = { costPerQuestionInr: '0.3000', costFromOwnUse: true };
      expect(await rowOf(institutionId)).toMatchObject({ ...own, questionsThisMonth: 0 });
      expect(await platform()).toMatchObject(own);
    });

    it('lists only active Institutions of active Societies, and says 404 to PLT-47 for the others', async () => {
      expect((await listed()).toSorted()).toEqual([institutionId, otherInstitutionId].toSorted());
      await setStatus('institutions', otherInstitutionId, 0);
      expect(await listed()).toEqual([institutionId]);
      expect((await patch(otherInstitutionId, { version: 1, aiEnabled: false })).status).toBe(404);
      // A deactivated Society takes its Institutions out of the list, whatever their own state.
      await setStatus('societies', societyId, 0);
      expect(await listed()).toEqual([]);
      expect((await patch(institutionId, { version: 1, aiEnabled: false })).status).toBe(404);
      await setStatus('societies', societyId, 1);
      await setStatus('institutions', otherInstitutionId, 1);
    });

    it('pages the list', async () => {
      const page = succeeded(await usage('&limit=1&page=2'), 200, 'usage');
      expect(page.body.meta).toMatchObject({ page: 2, limit: 1, totalItems: 2, totalPages: 2 });
      expect(page.body.data as unknown as UsageRow[]).toHaveLength(1);
    });

    it('refuses what it cannot read, and everybody but Super Admin', async () => {
      for (const query of [
        '&month=2026-13',
        '&month=26-01',
        '&sort=name',
        '&q=a',
        '&societyId=x',
      ]) {
        const res = await usage(query);
        expect([query, res.status]).toEqual([query, 400]);
      }
      for (const token of [owner.token, admin.token, parentToken]) {
        expect((await api('get', '/v1/platform/ai-usage', token)).status).toBe(403);
      }
    });
  });

  describe('PLT-47 the switch and the cap', () => {
    it('sets the cap, answers the Institution’s row and takes effect on the next question', async () => {
      const res = succeeded(
        await patch(institutionId, { version: 1, monthlyQuestionCap: 1 }),
        200,
        'set',
      );
      expect(res.body.data).toMatchObject({
        institutionId,
        monthlyQuestionCap: 1,
        effectiveCap: 1,
        aiEnabled: true,
        version: 2,
      });
      expect((await ask()).status).toBe(200);
      const refused = await ask();
      expect([refused.status, refused.body.code]).toEqual([429, 'AI_MONTHLY_LIMIT']);
      // A cap lower than the use stops it at once; null goes back to the platform default.
      succeeded(await patch(institutionId, { version: 2, monthlyQuestionCap: null }), 200, 'reset');
      expect((await ask()).status).toBe(200);
      expect(await rowOf(institutionId)).toMatchObject({
        monthlyQuestionCap: null,
        effectiveCap: 3000,
        questionsThisMonth: 2,
        version: 3,
      });
    });

    it('switches the assistant off and on again', async () => {
      succeeded(await patch(institutionId, { version: 1, aiEnabled: false }), 200, 'off');
      const refused = await ask();
      expect([refused.status, refused.body.code]).toEqual([403, 'AI_DISABLED']);
      expect(await rowOf(institutionId)).toMatchObject({ aiEnabled: false, version: 2 });
      // The other Institution of the Society is not affected.
      expect(await rowOf(otherInstitutionId)).toMatchObject({ aiEnabled: true, version: 1 });
      succeeded(await patch(institutionId, { version: 2, aiEnabled: true }), 200, 'on');
      expect((await ask()).status).toBe(200);
    });

    it('answers 409 to a stale version and changes nothing when nothing changes', async () => {
      succeeded(await patch(institutionId, { version: 1, monthlyQuestionCap: 10 }), 200, 'set');
      const stale = await patch(institutionId, { version: 1, monthlyQuestionCap: 20 });
      expect([stale.status, stale.body.code]).toEqual([409, 'VERSION_CONFLICT']);
      expect(await rowOf(institutionId)).toMatchObject({ monthlyQuestionCap: 10, version: 2 });
      // The same values again: no new version and no audit entry.
      succeeded(await patch(institutionId, { version: 2, monthlyQuestionCap: 10 }), 200, 'same');
      expect((await rowOf(institutionId)).version).toBe(2);
      // An Institution without settings that is "changed" to the defaults stays without them.
      succeeded(await patch(otherInstitutionId, { version: 1, aiEnabled: true }), 200, 'same');
      expect((await rowOf(otherInstitutionId)).version).toBe(1);
      const entries = await readAuditRows<{ action: string }>(
        ownerDb,
        sql`entity_id in (${institutionId}, ${otherInstitutionId}) and action = 'ai_settings.update'`,
      );
      expect(entries).toHaveLength(1);
    });

    it('lets one of two first changes win, and tells the other', async () => {
      const [a, b] = await Promise.all([
        patch(institutionId, { version: 1, monthlyQuestionCap: 5 }),
        patch(institutionId, { version: 1, monthlyQuestionCap: 6 }),
      ]);
      expect([a.status, b.status].toSorted()).toEqual([200, 409]);
      expect((await rowOf(institutionId)).version).toBe(2);
    });

    it('makes a change wait for another that holds the settings, and then answers 409 to the stale one', async () => {
      succeeded(await patch(institutionId, { version: 1, monthlyQuestionCap: 10 }), 200, 'set');
      let release!: () => void;
      const open = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked!: () => void;
      const taken = new Promise<void>((resolve) => {
        locked = resolve;
      });
      // Another screen's change is half done: the row is changed (version 3) and not yet committed.
      const holder = ownerDb.transaction().execute(async (tx) => {
        await sql`select set_config('app.role_code', '1', true)`.execute(tx);
        await sql`update ai_institution_settings set monthly_question_cap = 20 where institution_id = ${institutionId}`.execute(
          tx,
        );
        locked();
        await open;
      });
      await taken;
      const pending = patch(institutionId, { version: 2, monthlyQuestionCap: 30 });
      await new Promise((resolve) => setTimeout(resolve, 500));
      release();
      await holder;
      const res = await pending;
      expect([res.status, res.body.code]).toEqual([409, 'VERSION_CONFLICT']);
      expect(await rowOf(institutionId)).toMatchObject({ monthlyQuestionCap: 20, version: 3 });
    });

    it('refuses what is not a setting', async () => {
      const cases: [string, object, number][] = [
        ['no version', { monthlyQuestionCap: 5 }, 400],
        ['no setting', { version: 1 }, 400],
        ['a negative cap', { version: 1, monthlyQuestionCap: -1 }, 400],
        ['a cap over a million', { version: 1, monthlyQuestionCap: 1_000_001 }, 400],
        ['a fraction', { version: 1, monthlyQuestionCap: 2.5 }, 400],
        ['a number in text', { version: 1, monthlyQuestionCap: '5' }, 400],
        ['a null switch', { version: 1, aiEnabled: null }, 400],
        ['a switch in text', { version: 1, aiEnabled: 'false' }, 400],
      ];
      for (const [name, body, status] of cases) {
        expect([name, (await patch(institutionId, body)).status]).toEqual([name, status]);
      }
      expect((await rowOf(institutionId)).version).toBe(1);
      expect((await patch(MISSING, { version: 1, aiEnabled: false })).status).toBe(404);
      expect((await patch('not-a-uuid', { version: 1, aiEnabled: false })).status).toBe(404);
      for (const token of [owner.token, admin.token, parentToken]) {
        expect((await patch(institutionId, { version: 1, aiEnabled: false }, token)).status).toBe(
          403,
        );
      }
    });

    it('audits what changed, old and new, with the Society and the Institution', async () => {
      succeeded(await patch(institutionId, { version: 1, monthlyQuestionCap: 40 }), 200, 'set');
      succeeded(await patch(institutionId, { version: 2, aiEnabled: false }), 200, 'off');
      const entries = await readAuditRows<{
        action: string;
        society_id: string;
        institution_id: string;
        old_values: Record<string, unknown>;
        new_values: Record<string, unknown>;
      }>(ownerDb, sql`entity_id = ${institutionId} and action = 'ai_settings.update'`);
      expect(entries).toHaveLength(2);
      expect(entries[0]).toMatchObject({
        society_id: societyId,
        institution_id: institutionId,
        old_values: { monthly_question_cap: null },
        new_values: { monthly_question_cap: 40 },
      });
      expect(entries[1]).toMatchObject({
        old_values: { ai_enabled: true },
        new_values: { ai_enabled: false },
      });
    });
  });

  describe('the notices at 80% and 100% of the cap', () => {
    it('tells the Owners and Admins of that Institution once at each line', async () => {
      succeeded(await patch(institutionId, { version: 1, monthlyQuestionCap: 5 }), 200, 'set');
      for (let n = 1; n <= 3; n++) await ask();
      await drain();
      expect(await notices(owner.token)).toHaveLength(0);
      // The fourth answer is 80% of five; the fifth is all of it. Asked together, each line still speaks once.
      await Promise.all([ask(), ask()]);
      await drain();
      for (const person of [owner, admin]) {
        expect((await notices(person.token)).map((item) => item.title).toSorted()).toEqual([
          'Assistant limit reached',
          'Assistant use at 80% of the limit',
        ]);
      }
      expect((await notices(owner.token)).every((item) => item.target === null)).toBe(true);
      // Nobody at the other Institution is told, and a refused question says nothing more.
      expect(await notices(otherAdmin.token)).toHaveLength(0);
      expect((await ask()).status).toBe(429);
      await drain();
      expect(await notices(owner.token)).toHaveLength(2);
      expect((await rowOf(institutionId)).capUsedPercent).toBe(100);
    });

    it('says nothing more at a later answer that is still under the next line', async () => {
      succeeded(await patch(institutionId, { version: 1, monthlyQuestionCap: 10 }), 200, 'set');
      for (let n = 1; n <= 8; n++) await ask();
      await drain();
      expect(await notices(owner.token)).toHaveLength(1);
      // The ninth answer is 90%: past the 80% line already told, short of the 100% line. The clock moved on, so a
      // repeated notice would be a second one in the inbox.
      await ask();
      await drain();
      expect(await notices(owner.token)).toHaveLength(1);
      expect(await notices(admin.token)).toHaveLength(1);
    });

    it('claims a notice only for a child of the caller', async () => {
      const database = t.app.get(DatabaseService);
      const month = `${TODAY.slice(0, 7)}-01`;
      const claim = (
        tenant: { personId: string; roleCode: number; childIds?: string[] },
        student: string,
      ) =>
        database.transaction(tenant, (tx) =>
          sql`select ai_claim_cap_notice(${student}::uuid, ${month}::date, 80::smallint)`.execute(
            tx,
          ),
        );
      // Another family's child, a child that does not exist, and a caller who is not a parent.
      await expect(
        claim({ personId: owner.person, roleCode: 5, childIds: [randomUUID()] }, asha.id),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        claim({ personId: owner.person, roleCode: 5, childIds: [asha.id] }, randomUUID()),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(claim({ personId: owner.person, roleCode: 4 }, asha.id)).rejects.toMatchObject({
        code: '42501',
      });
      // The guardian's own child claims it, once.
      const own = { personId: owner.person, roleCode: 5, childIds: [asha.id] };
      expect((await claim(own, asha.id)).rows[0]).toEqual({ ai_claim_cap_notice: true });
      expect((await claim(own, asha.id)).rows[0]).toEqual({ ai_claim_cap_notice: false });
    });

    it('says nothing for a cap of zero', async () => {
      succeeded(await patch(institutionId, { version: 1, monthlyQuestionCap: 0 }), 200, 'set');
      expect((await ask()).status).toBe(429);
      await drain();
      expect(await notices(owner.token)).toHaveLength(0);
    });
  });
});
