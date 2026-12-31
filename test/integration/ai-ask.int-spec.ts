import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import request from 'supertest';
import { AppConfig } from '../../src/config/app-config.js';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { AiModel } from '../../src/modules/ai/ai-model.js';
import { REFUSAL } from '../../src/modules/ai/ai-prompt.js';
import { FakeAiModel } from '../../src/modules/ai/fake-ai-model.js';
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
/** A Tuesday inside the academic year the tests make (June to March). */
const TODAY = '2026-11-17';

const parentEmail = () => `${Math.random().toString(36).slice(2)}@parent.test`;
const guardianOf = (email: string) => ({
  firstName: 'Ravi',
  relation: 1,
  phone: { countryCode: '91', number: '9845012345' },
  email,
  isPrimary: true,
  isEmergencyContact: true,
});

interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

/** The events of a stream, in order. */
const eventsOf = (text: string): SseEvent[] =>
  text
    .split('\n\n')
    .filter((block) => block.trim() !== '')
    .map((block) => {
      const [event, data] = block.split('\n');
      return {
        event: event!.slice('event: '.length),
        data: JSON.parse(data!.slice('data: '.length)) as Record<string, unknown>,
      };
    });

/** What the session says about the caller's role and school right now. */
const sessionSettings = (tx: Transaction<unknown>) =>
  sql<{ role: string | null; society: string | null; institutions: string | null }>`
    select current_setting('app.role_code', true) as role, current_setting('app.society_id', true) as society,
      current_setting('app.institution_ids', true) as institutions
  `
    .execute(tx)
    .then((res) => res.rows[0]);

/** AI-03 (API design 10.24): asking the assistant, and the answer streamed word by word. */
describe('AI-03 ask the assistant (PRD 7.15)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let model: FakeAiModel;
  let env: Record<string, unknown>;
  let societyId: string;
  let institutionId: string;
  let year: string;
  let classId: string;
  let sectionId: string;
  let owner: SignedInPerson;
  let teacherToken: string;
  let asha: SchoolStudent;
  let bala: SchoolStudent;
  let parentToken: string;
  let sibling: string;

  const ask = (studentId: string, message: unknown, token = parentToken) =>
    request(t.app.getHttpServer())
      .post('/v1/ai/messages')
      .set('Authorization', `Bearer ${token}`)
      .set('Accept', 'text/event-stream')
      .send({ studentId, message });
  const streamed = async (
    studentId: string,
    message = 'How is my attendance?',
    token = parentToken,
  ) => {
    const res = await ask(studentId, message, token);
    expect(res.status).toBe(200);
    return eventsOf(res.text);
  };
  /** Whole seconds from the fake clock (each sign-in moves it on) to a moment. */
  const secondsUntil = (moment: string) =>
    Math.ceil((new Date(moment).getTime() - t.clock.now().getTime()) / 1000);
  const today = async (studentId: string) =>
    succeeded(
      await api('get', `/v1/ai/conversations/today?studentId=${studentId}`, parentToken),
      200,
      'today',
    ).body.data as unknown as {
      messages: { sender: string; content: string; parts: unknown }[];
      remainingToday: number;
    };
  const asSuperAdmin = () => ({ personId: owner.person, roleCode: 1 });
  const usageLog = () =>
    database.transaction(
      asSuperAdmin(),
      async (tx) =>
        (
          await sql<{
            call_outcome: number;
            input_tokens: number;
            model: string;
            prompt_version: number;
          }>`
          select call_outcome, input_tokens, model, prompt_version from ai_usage_events
          where institution_id = ${institutionId} order by created_at, id
        `.execute(tx)
        ).rows,
    );
  const dayTotal = () =>
    database.transaction(asSuperAdmin(), async (tx) =>
      Number(
        (
          await sql<{ n: string | null }>`
            select sum(question_count)::text as n from ai_usage_daily where institution_id = ${institutionId}
          `.execute(tx)
        ).rows[0]!.n ?? 0,
      ),
    );
  /** The places held for questions being answered now; none once every call is recorded. */
  const asOwnerRole = <T>(work: (tx: Transaction<unknown>) => Promise<T>): Promise<T> =>
    ownerDb.transaction().execute(async (tx) => {
      await sql`select set_config('app.role_code', '1', true)`.execute(tx);
      return work(tx);
    });
  const held = () =>
    asOwnerRole(async (tx) =>
      Number(
        (
          await sql<{ n: string }>`
            select count(*)::text as n from ai_question_reservations where institution_id = ${institutionId}
          `.execute(tx)
        ).rows[0]!.n,
      ),
    );
  /** Puts a place into the table as the owner's, for a question in progress; the ID of the place. */
  const hold = async (expiresInSeconds: number) => {
    const id = randomUUID();
    await asOwnerRole((tx) =>
      sql`
        insert into ai_question_reservations (id, expires_at, society_id, institution_id, student_id, user_id)
        values (${id}, now() + make_interval(secs => ${expiresInSeconds}), ${societyId},
          ${institutionId}, ${asha.id}, ${owner.person})
      `.execute(tx),
    );
    return id;
  };
  /** A call the model made for Asha, recorded as her parent would: `outcome` 1 answered, 2 failed, 3 cancelled. */
  const recorded = (outcome: number, at: string) =>
    database.transaction({ personId: owner.person, roleCode: 5, childIds: [asha.id] }, (tx) =>
      sql`select ai_record_call(${asha.id}, ${at.slice(0, 10)}::date, 'fake-model', 1::smallint, 1, 1, 0, ${outcome}::smallint, ${at}::timestamptz)`.execute(
        tx,
      ),
    );
  const setSettings = (aiEnabled: boolean, cap: number | null) =>
    database.transaction(asSuperAdmin(), (tx) =>
      sql`
        insert into ai_institution_settings (institution_id, society_id, ai_enabled, monthly_question_cap)
        values (${institutionId}, ${societyId}, ${aiEnabled}, ${cap})
      `.execute(tx),
    );
  const withEnv = async (changes: Record<string, unknown>, run: () => Promise<void>) => {
    const before = Object.fromEntries(Object.keys(changes).map((name) => [name, env[name]]));
    Object.assign(env, changes);
    try {
      await run();
    } finally {
      Object.assign(env, before);
    }
  };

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
    model = t.app.get(AiModel, { strict: false }) as FakeAiModel;
    env = t.app.get(AppConfig).env as unknown as Record<string, unknown>;
  });

  afterAll(async () => {
    await sql`select maintenance.drop_ai_chat_partitions_before((now() at time zone 'Asia/Kolkata')::date)`.execute(
      ownerDb,
    );
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    t.clock.set(`${TODAY}T05:00:00.000Z`);
    model.reset();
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

  it('streams the answer word by word, then a done event with the question, the answer and what is left', async () => {
    model.answerNext('Your attendance is 92 percent this month. Keep it up!');
    const events = await streamed(asha.id);
    expect(events.map((e) => e.event)).toEqual([
      'start',
      ...Array.from({ length: events.length - 2 }, () => 'delta'),
      'done',
    ]);
    expect(events.length).toBeGreaterThan(3);
    const deltas = events.filter((e) => e.event === 'delta').map((e) => e.data.text as string);
    // Whole words only, and together exactly the answer.
    for (const piece of deltas.slice(0, -1)) expect(piece.endsWith(' ')).toBe(true);
    expect(deltas.join('')).toBe('Your attendance is 92 percent this month. Keep it up!');
    const done = events.at(-1)!.data as {
      question: { id: string; content: string };
      answer: { id: string; content: string };
      suggestions: string[];
      remainingToday: number;
    };
    expect(events[0]!.data.questionId).toBe(done.question.id);
    expect(done.question.content).toBe('How is my attendance?');
    expect(done.answer.content).toBe(deltas.join(''));
    expect(done.remainingToday).toBe(19);
    expect(done.suggestions.length).toBeGreaterThanOrEqual(1);
  });

  it('sends a learning answer part by part, and keeps the parts with their plain words for today', async () => {
    model.answerNext(
      [
        '@example',
        'Cut one roti into 4 equal pieces and eat 1.',
        '@picture fraction',
        'parts: 4',
        'shaded: 1',
        '@formula',
        '\\frac{1}{4} || ¼ || one by four',
        '@turn',
        'Eat one more: what fraction is that?',
      ].join('\n'),
    );
    const events = await streamed(asha.id, 'What is a fraction?');
    expect(events.map((e) => e.event)).toEqual([
      'start',
      'part',
      'delta',
      'part',
      'part',
      'delta',
      'part',
      'delta',
      'done',
    ]);
    const parts = events.filter((e) => e.event === 'part').map((e) => e.data.part);
    expect(parts).toEqual([
      { type: 'example', text: 'Cut one roti into 4 equal pieces and eat 1.' },
      { type: 'picture', picture: { kind: 'fraction', shape: 'circle', parts: 4, shaded: 1 } },
      { type: 'formula', tex: '\\frac{1}{4}', plain: '¼', spoken: 'one by four' },
      { type: 'turn', text: 'Eat one more: what fraction is that?' },
    ]);
    const words =
      'Cut one roti into 4 equal pieces and eat 1.\n\n¼\n\nEat one more: what fraction is that?';
    expect(
      events
        .filter((e) => e.event === 'delta')
        .map((e) => e.data.text)
        .join(''),
    ).toBe(words);
    const done = events.at(-1)!.data as { answer: { content: string; parts: unknown } };
    expect(done.answer).toMatchObject({ content: words, parts });
    const chat = await today(asha.id);
    expect(chat.messages.map((m) => [m.content, m.parts])).toEqual([
      ['What is a fraction?', null],
      [words, parts],
    ]);
    // The next question shows the model its answer in parts, as it is asked to write them.
    await streamed(asha.id, 'Explain more simply');
    expect(model.requests[1]!.history[1]!.text).toContain('@picture fraction\nshape: circle');
  });

  it('stores both messages once the answer is complete, and counts the question', async () => {
    await streamed(asha.id, 'When is the next holiday?');
    const chat = await today(asha.id);
    expect(chat.messages.map((m) => [m.sender, m.content])).toEqual([
      ['user', 'When is the next holiday?'],
      ['assistant', 'Your attendance is looking good this month.'],
    ]);
    expect(chat.remainingToday).toBe(19);
    expect(await dayTotal()).toBe(1);
    const log = await usageLog();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ call_outcome: 1, model: 'fake-model' });
    expect(log[0]!.prompt_version).toBe(5);
    expect(log[0]!.input_tokens).toBeGreaterThan(0);
  });

  it('shows the model the rules and the child’s summary without the child’s name, and then today’s chat', async () => {
    await streamed(asha.id, 'First question');
    await streamed(asha.id, 'Second question');
    const [first, second] = model.requests;
    expect(first!.system).toContain('under 60 words');
    expect(first!.system).toContain('words of the answer under 150');
    expect(first!.system).toContain('CLASS: ');
    expect(first!.system).not.toContain('CLASS: none');
    expect(first!.system).toContain(REFUSAL);
    expect(first!.system).toContain('Today is Tuesday, 2026-11-17');
    expect(first!.system).toContain('ATTENDANCE');
    for (const name of ['Asha', 'Menon', 'Ravi']) expect(first!.system).not.toContain(name);
    expect(first!.question).toBe('First question');
    expect(first!.history).toEqual([]);
    expect(second!.history).toEqual([
      { role: 'user', text: 'First question' },
      { role: 'assistant', text: 'Your attendance is looking good this month.' },
    ]);
  });

  it('counts the child’s questions over every guardian against the daily limit', async () => {
    await withEnv({ AI_DAILY_QUESTION_LIMIT: 2 }, async () => {
      await streamed(asha.id);
      // A second guardian of the same child asks as well.
      await database.transaction(
        { personId: owner.person, roleCode: 5, childIds: [asha.id] },
        (tx) =>
          sql`select ai_record_call(${asha.id}, ${TODAY}::date, 'fake-model', 1::smallint, 1, 1, 0, 1::smallint, ${`${TODAY}T05:00:00Z`}::timestamptz)`.execute(
            tx,
          ),
      );
      const refused = await ask(asha.id, 'One more?');
      expect([refused.status, refused.body.code]).toEqual([429, 'AI_DAILY_LIMIT']);
      expect(refused.body.message).toBe('Daily query limit reached.');
      expect(Number(refused.headers['retry-after'])).toBe(secondsUntil(`${TODAY}T18:30:00Z`));
      expect(model.requests).toHaveLength(1);
      // Another child is not held by it.
      expect((await streamed(bala.id, 'A sibling’s turn', sibling)).at(-1)?.event).toBe('done');
    });
  });

  it('stops at the Institution’s monthly cap with 429 AI_MONTHLY_LIMIT until the 1st', async () => {
    await setSettings(true, 2);
    await streamed(asha.id);
    await streamed(bala.id, 'A sibling’s turn', sibling);
    const refused = await ask(asha.id, 'Over the cap');
    expect([refused.status, refused.body.code]).toEqual([429, 'AI_MONTHLY_LIMIT']);
    expect(refused.body.message).toBe('Monthly AI limit reached for this school.');
    // 13 days and 18.5 hours to 00:00 IST on 1 December.
    expect(Number(refused.headers['retry-after'])).toBe(secondsUntil('2026-11-30T18:30:00Z'));
    expect(await dayTotal()).toBe(2);
  });

  it('lets only two of six questions started together through a daily limit of 2', async () => {
    await withEnv({ AI_DAILY_QUESTION_LIMIT: 2 }, async () => {
      model.slowBy(300);
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) => ask(asha.id, `Question ${i.toString()}`)),
      );
      const answered = results.filter((res) => res.status === 200);
      expect(answered).toHaveLength(2);
      for (const res of results.filter((r) => r.status !== 200)) {
        expect([res.status, res.body.code]).toEqual([429, 'AI_DAILY_LIMIT']);
      }
      expect(model.requests).toHaveLength(2);
      expect(await dayTotal()).toBe(2);
      expect(await held()).toBe(0);
    });
  });

  it('lets only two of six questions started together through the school’s cap of 2', async () => {
    await setSettings(true, 2);
    model.slowBy(300);
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        i % 2 === 0 ? ask(asha.id, `A${i.toString()}`) : ask(bala.id, `B${i.toString()}`, sibling),
      ),
    );
    expect(results.filter((res) => res.status === 200)).toHaveLength(2);
    for (const res of results.filter((r) => r.status !== 200)) {
      expect([res.status, res.body.code]).toEqual([429, 'AI_MONTHLY_LIMIT']);
    }
    expect(model.requests).toHaveLength(2);
    expect(await dayTotal()).toBe(2);
    expect(await held()).toBe(0);
  });

  it('counts a place held for a question being answered, and forgets one that expired', async () => {
    await withEnv({ AI_DAILY_QUESTION_LIMIT: 1 }, async () => {
      await hold(-5);
      // The expired place is no question in progress: the child may ask.
      expect((await ask(asha.id, 'After an expired one')).status).toBe(200);
      expect(await held()).toBe(0);
    });
    await withEnv({ AI_DAILY_QUESTION_LIMIT: 2 }, async () => {
      await hold(60);
      // One answered, one in progress: that is the limit.
      expect((await ask(asha.id, 'Over the limit')).body.code).toBe('AI_DAILY_LIMIT');
    });
  });

  it.each([
    ['school', () => institutionId],
    ['child', () => asha.id],
  ])(
    'makes questions about the same %s wait for each other while one is being counted',
    async (kind, key) => {
      // A test transaction holds the lock the function takes; the question must wait for it, not slip past.
      const lock = `ai:${kind === 'school' ? 'institution' : 'child'}:${key()}`;
      let release!: () => void;
      const open = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked!: () => void;
      const taken = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const holder = ownerDb.transaction().execute(async (tx) => {
        await sql`select pg_advisory_xact_lock(hashtextextended(${lock}, 0))`.execute(tx);
        locked();
        await open;
      });
      await taken;
      const pending = Promise.all([ask(asha.id, 'First'), ask(asha.id, 'Second')]);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(model.requests).toHaveLength(0);
      release();
      await holder;
      const results = await pending;
      expect(results.map((res) => res.status)).toEqual([200, 200]);
      expect(model.requests).toHaveLength(2);
    },
  );

  it('puts the session’s settings back after it reserves and releases a place', async () => {
    const guardian = { personId: owner.person, roleCode: 5, childIds: [asha.id] };
    await database.transaction(guardian, async (tx) => {
      const before = await sessionSettings(tx as unknown as Transaction<unknown>);
      expect(before!.role).toBe('5');
      const id = randomUUID();
      const reserved = await sql<{ outcome: string }>`
        select * from ai_reserve_question(${id}::uuid, ${asha.id}::uuid, ${TODAY}::date, ${`${TODAY.slice(0, 7)}-01`}::date, 20, 3000, 60)
      `.execute(tx);
      expect(reserved.rows[0]!.outcome).toBe('ok');
      expect(await sessionSettings(tx as unknown as Transaction<unknown>)).toEqual(before);
      await sql`select ai_release_question(${id}::uuid)`.execute(tx);
      expect(await sessionSettings(tx as unknown as Transaction<unknown>)).toEqual(before);
    });
    expect(await held()).toBe(0);
  });

  it('lets only the guardian who asked give a place back', async () => {
    const id = await hold(60);
    const stranger = { personId: randomUUID(), roleCode: 5, childIds: [bala.id] };
    await database.transaction(stranger, (tx) =>
      sql`select ai_release_question(${id}::uuid)`.execute(tx),
    );
    expect(await held()).toBe(1);
    await database.transaction({ personId: owner.person, roleCode: 5, childIds: [asha.id] }, (tx) =>
      sql`select ai_release_question(${id}::uuid)`.execute(tx),
    );
    expect(await held()).toBe(0);
  });

  it('counts answered questions only against the daily limit, and only those of the day', async () => {
    await withEnv({ AI_DAILY_QUESTION_LIMIT: 1 }, async () => {
      // A failed call, a cancelled one, one from yesterday and one stamped for tomorrow (00:00 in India) are no
      // question of today: the child may still ask.
      await recorded(2, `${TODAY}T04:00:00Z`);
      await recorded(3, `${TODAY}T04:30:00Z`);
      await recorded(1, '2026-11-16T10:00:00Z');
      await recorded(1, '2026-11-17T18:30:00Z');
      expect((await ask(asha.id, 'Today’s only one')).status).toBe(200);
      // Now today has one answered: that is the limit.
      expect((await ask(asha.id, 'Over')).body.code).toBe('AI_DAILY_LIMIT');
    });
  });

  it('gives the place back when the answer fails or is cancelled', async () => {
    model.failNext();
    expect((await ask(asha.id, 'Fails')).text).toContain('AI_UNAVAILABLE');
    expect(await held()).toBe(0);
  });

  it('lets the app role reach the reservations only through the two functions, for the caller’s own child', async () => {
    const guardian = { personId: owner.person, roleCode: 5, childIds: [asha.id] };
    await expect(
      database.transaction(guardian, (tx) =>
        sql`select count(*) from ai_question_reservations`.execute(tx),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      database.transaction(guardian, (tx) =>
        sql`select * from ai_reserve_question(${randomUUID()}::uuid, ${bala.id}::uuid, ${TODAY}::date, ${`${TODAY.slice(0, 7)}-01`}::date, 20, 3000, 60)`.execute(
          tx,
        ),
      ),
    ).rejects.toThrow(/not about a child of the caller/);
    await expect(
      database.transaction({ personId: owner.person, roleCode: 4 }, (tx) =>
        sql`select ai_release_question(${randomUUID()}::uuid)`.execute(tx),
      ),
    ).rejects.toThrow(/not about a child of the caller/);
  });

  it('uses the platform default cap when the Institution has none of its own', async () => {
    await withEnv({ AI_DEFAULT_MONTHLY_QUESTIONS: 1 }, async () => {
      await streamed(asha.id);
      expect((await ask(asha.id, 'Again')).body.code).toBe('AI_MONTHLY_LIMIT');
    });
  });

  it('refuses with 403 AI_DISABLED when Super Admin switched the assistant off for the school', async () => {
    await setSettings(false, null);
    const refused = await ask(asha.id, 'Hello');
    expect([refused.status, refused.body.code]).toEqual([403, 'AI_DISABLED']);
    expect(model.requests).toHaveLength(0);
    expect((await today(asha.id)).messages).toEqual([]);
  });

  it('refuses with 503 AI_PAUSED while the platform pauses it, and stores nothing', async () => {
    await withEnv({ AI_PAUSED: true }, async () => {
      const refused = await ask(asha.id, 'Hello');
      expect([refused.status, refused.body.code]).toEqual([503, 'AI_PAUSED']);
      expect(refused.headers['retry-after']).toBeDefined();
    });
    expect(await usageLog()).toEqual([]);
  });

  it('tells a failure in an error event, logs it as failed, and does not count or store the question', async () => {
    model.failNext();
    const events = await streamed(asha.id);
    expect(events.map((e) => e.event)).toEqual(['start', 'error']);
    expect(events[1]!.data).toEqual({
      code: 'AI_UNAVAILABLE',
      message: 'The assistant is busy, please try again.',
    });
    expect((await usageLog()).map((row) => row.call_outcome)).toEqual([2]);
    expect(await dayTotal()).toBe(0);
    const chat = await today(asha.id);
    expect(chat.messages).toEqual([]);
    expect(chat.remainingToday).toBe(20);
  });

  it('gives up after the time limit with the same error, and does not count it', async () => {
    await withEnv({ AI_TIMEOUT_MS: 1000 }, async () => {
      model.holdNext();
      const events = await streamed(asha.id);
      expect(events.at(-1)).toMatchObject({ event: 'error', data: { code: 'AI_UNAVAILABLE' } });
    });
    expect((await usageLog()).map((row) => row.call_outcome)).toEqual([2]);
    expect(await dayTotal()).toBe(0);
  });

  it('cancels the call to the model when the phone goes away, and the question does not count', async () => {
    await t.app.listen(0);
    const { port } = t.app.getHttpServer().address() as AddressInfo;
    model.holdNext();
    const body = JSON.stringify({ studentId: asha.id, message: 'Hello?' });
    const sent = new Promise<void>((resolve, reject) => {
      const call = http.request(
        {
          port,
          method: 'POST',
          path: '/v1/ai/messages',
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
            authorization: `Bearer ${parentToken}`,
          },
        },
        (res) => {
          res.once('data', () => {
            // The first words arrived; the phone goes away.
            call.destroy();
            resolve();
          });
        },
      );
      call.on('error', () => undefined);
      call.on('close', () => resolve());
      call.setTimeout(10_000, () => reject(new Error('no answer')));
      call.end(body);
    });
    await sent;
    for (let waited = 0; waited < 5000 && (await usageLog()).length === 0; waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(model.requests[0]!.signal.aborted).toBe(true);
    expect((await usageLog()).map((row) => row.call_outcome)).toEqual([3]);
    expect(await dayTotal()).toBe(0);
    expect((await today(asha.id)).messages).toEqual([]);
  });

  it('keeps a parent to their own child, and the assistant to parents', async () => {
    expect((await ask(bala.id, 'Hello')).status).toBe(404);
    for (const token of [teacherToken, owner.token]) {
      const refused = await ask(asha.id, 'Hello', token);
      expect([refused.status, refused.body.code]).toEqual([403, 'FORBIDDEN']);
    }
    expect((await ask(asha.id, 'Hello', 'not-a-token')).status).toBe(401);
    succeeded(await api('post', `/v1/students/${asha.id}/block`, owner.token, {}), 200, 'block');
    const blocked = await ask(asha.id, 'Hello');
    expect([blocked.status, blocked.body.code]).toEqual([403, 'CHILD_ACCESS_BLOCKED']);
    expect(model.requests).toHaveLength(0);
  });

  it('refuses a question that is missing, blank, too long or not text, and a child that is no ID', async () => {
    for (const message of [undefined, '', '   ', 'x'.repeat(1001), 5, null]) {
      const refused = await ask(asha.id, message);
      expect(refused.status).toBe(400);
    }
    expect((await ask('nope', 'Hello')).status).toBe(400);
    expect((await ask(asha.id, 'x'.repeat(1000))).status).toBe(200);
  });
});
