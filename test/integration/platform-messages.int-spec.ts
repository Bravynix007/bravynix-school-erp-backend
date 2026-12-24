import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import {
  createPool,
  DatabaseService,
  type Tx,
} from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { JobRunner } from '../../src/platform/jobs/index.js';
import { PushSender, type PushMessage } from '../../src/platform/notifications/index.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { readAuditRows } from '../support/audit-rows.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit, succeeded, type SchoolStaff } from '../support/school-kit.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');

const OWNERS = 1;
const STAFF = 2;
const EVERYONE = 3;

const mail = () => `${Math.random().toString(36).slice(2)}@parent.test`;
const guardian = (email: string) => ({
  firstName: 'Ravi',
  relation: 1,
  phone: { countryCode: '91', number: '9845012345' },
  email,
  isPrimary: true,
  isEmergencyContact: true,
});

/**
 * PLT-55 and PLT-56 (API design 10.4k): a Super Admin's message reaches the Owners, the staff or everyone of every
 * active Society, each person once.
 */
describe('platform messages', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let runner: JobRunner;
  let sender: PushSender;
  let pushed: PushMessage[];
  let admin: string;

  let societyId: string;
  let institutionId: string;
  let owner: SignedInPerson;
  let principalAdmin: SignedInPerson;
  let teacher: SchoolStaff;
  let otherOwner: SignedInPerson;
  let closedOwner: SignedInPerson;
  /** A teacher and a parent of a deactivated Society, and of a deactivated Institution of an active one. */
  let closedTeacher: SchoolStaff;
  let closedParent: string;
  let shutTeacher: SchoolStaff;
  let shutParent: string;
  /** A parent with a child in one school, and one with a child in each of two Societies. */
  let parent: string;
  let parentOfTwo: string;

  const drain = async () => {
    while (await runner.runNext()) {
      // the worker drains the queue
    }
  };
  const send = (fields: object, token = admin, key: string | null = randomUUID()) => {
    let req = request(t.app.getHttpServer())
      .post('/v1/platform/messages')
      .set('Authorization', `Bearer ${token}`);
    if (key !== null) req = req.set('Idempotency-Key', key);
    return req
      .send({ audienceType: EVERYONE, title: 'Maintenance', body: 'Down on Sunday.', ...fields })
      .then((res) => ({
        status: res.status,
        body: res.body as { code: string; data: { id: string; recipientCount: number } },
        headers: res.headers,
      }));
  };
  const sent = async (fields: object = {}) => {
    const res = await send(fields);
    expect({ status: res.status, body: res.body }).toMatchObject({ status: 202 });
    await drain();
    return res.body.data;
  };
  /** The user IDs that have the message in their inbox, one for each row. */
  const told = async (messageId: string) => {
    const { rows } = await sql<{ user_id: string }>`
      select user_id from inbox_items where source_key = ${`platform:${messageId}`}`.execute(
      ownerDb,
    );
    return rows.map((row) => row.user_id);
  };
  const userId = async (email: string) => {
    const { rows } = await sql<{ id: string }>`select id from users where email = ${email}`.execute(
      ownerDb,
    );
    return rows[0]!.id;
  };
  /** Of the people this test made, who was told. */
  const reached = async (messageId: string) => {
    const everyone = await told(messageId);
    const made = {
      owner: owner.person,
      admin: principalAdmin.person,
      teacher: teacher.person.id,
      otherOwner: otherOwner.person,
      closedOwner: closedOwner.person,
      closedTeacher: closedTeacher.person.id,
      closedParent: await userId(closedParent),
      shutTeacher: shutTeacher.person.id,
      shutParent: await userId(shutParent),
      parent: await userId(parent),
      parentOfTwo: await userId(parentOfTwo),
    };
    return Object.entries(made)
      .filter(([, id]) => everyone.includes(id))
      .map(([name]) => name)
      .toSorted();
  };
  const block = async (section: 'owners' | 'staff' | 'students') => {
    const res = await api('post', '/v1/platform/access-blocks', admin, {
      section,
      societyId,
      ...(section === 'owners' ? {} : { institutionId }),
      reason: 'Dues',
    });
    succeeded(res, 201, `block ${section}`);
  };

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
    pushed = [];
    vi.spyOn(sender, 'send').mockImplementation((messages) => {
      pushed.push(...messages);
      return Promise.resolve(messages.map(() => 'sent' as const));
    });
    await clearLoginState(ownerDb);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    const classId = (await kit.masters(admin, 'predefined-classes')).find(
      (c) => c.code === 'C10',
    )!.id;
    const sectionCode = (await kit.masters(admin, 'predefined-sections'))[0]!.id;

    const school = async (ownerOfIt: SignedInPerson, emails: readonly string[]) => {
      const id = await kit.institution(ownerOfIt.token, categoryId);
      const year = await kit.year(ownerOfIt.token, id);
      const klass = await kit.klass(ownerOfIt.token, id, classId);
      const section = await kit.section(ownerOfIt.token, klass, sectionCode);
      for (const email of emails) {
        await kit.student(
          ownerOfIt.token,
          id,
          { academicYearId: year, classId: klass, sectionId: section },
          { guardians: [guardian(email)] },
        );
      }
      return id;
    };

    parent = mail();
    parentOfTwo = mail();
    societyId = await kit.society(admin);
    owner = await fixtures.owner(societyId);
    institutionId = await school(owner, [parent, parentOfTwo]);
    principalAdmin = await fixtures.institutionAdmin(societyId, [institutionId]);
    teacher = await kit.staff(owner.token, institutionId, categoryId, { firstName: 'Meera' });

    otherOwner = await fixtures.owner(await kit.society(admin));
    await school(otherOwner, [parentOfTwo]);

    shutParent = mail();
    const shut = await school(owner, [shutParent]);
    shutTeacher = await kit.staff(owner.token, shut, categoryId);
    succeeded(await api('delete', `/v1/institutions/${shut}`, owner.token), 200, 'shut school');

    const closed = await kit.society(admin);
    closedOwner = await fixtures.owner(closed);
    closedParent = mail();
    closedTeacher = await kit.staff(
      closedOwner.token,
      await school(closedOwner, [closedParent]),
      categoryId,
    );
    succeeded(await api('delete', `/v1/platform/societies/${closed}`, admin), 200, 'deactivate');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    // The message also reached the seeded people, whose inboxes other tests count. The rows' rules bind their
    // owner too, so the force is lifted for this one transaction.
    await ownerDb.transaction().execute(async (tx) => {
      await sql`alter table inbox_items no force row level security`.execute(tx);
      await sql`delete from inbox_items where source_key like 'platform:%'`.execute(tx);
      await sql`alter table inbox_items force row level security`.execute(tx);
    });
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  it('tells everyone of every active Society once, the parents of two Societies too', async () => {
    const fcmToken = randomUUID();
    succeeded(
      await api('put', '/v1/me/push-device', owner.token, { fcmToken, platform: 1 }),
      200,
      'register the phone',
    );
    const result = await sent();
    expect(await reached(result.id)).toEqual([
      'admin',
      'otherOwner',
      'owner',
      'parent',
      'parentOfTwo',
      'teacher',
    ]);
    const everyone = await told(result.id);
    expect(new Set(everyone).size).toBe(everyone.length);
    expect(result.recipientCount).toBe(everyone.length);

    const inbox = await api('get', '/v1/notifications?tab=2', owner.token);
    expect(inbox.body.data).toMatchObject([
      {
        title: 'Maintenance',
        body: 'Down on Sunday.',
        category: 0,
        senderDisplayName: 'Bravynix ERP',
        target: { type: 12, id: result.id },
      },
    ]);
    expect(pushed.filter((message) => message.token === fcmToken)).toMatchObject([
      { title: 'Maintenance', body: 'Down on Sunday.' },
    ]);
  });

  it('tells only the Owners, or only the staff, when the audience says so', async () => {
    const owners = await sent({ audienceType: OWNERS });
    expect(await reached(owners.id)).toEqual(['otherOwner', 'owner']);
    const staff = await sent({ audienceType: STAFF });
    expect(await reached(staff.id)).toEqual(['admin', 'otherOwner', 'owner', 'teacher']);
  });

  it('leaves out the people whose section is blocked', async () => {
    await block('students');
    await block('owners');
    const result = await sent();
    // The parent of two Societies is still told through the other one, whose students are not blocked.
    expect(await reached(result.id)).toEqual(['admin', 'otherOwner', 'parentOfTwo', 'teacher']);
    await block('staff');
    const again = await sent();
    expect(await reached(again.id)).toEqual(['otherOwner', 'parentOfTwo']);
  });

  it('tells nobody twice when a send is repeated with its key', async () => {
    const key = randomUUID();
    const first = await send({}, admin, key);
    await drain();
    const second = await send({}, admin, key);
    await drain();
    expect(second.status).toBe(202);
    expect(second.body.data).toEqual(first.body.data);
    expect(second.headers['idempotent-replayed']).toBe('true');
    const everyone = await told(first.body.data.id);
    expect(new Set(everyone).size).toBe(everyone.length);
    const other = await send({ title: 'Another' }, admin, key);
    expect([other.status, other.body.code]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
  });

  it('records the message, with its audit entry, and lists the newest first', async () => {
    const first = await sent({ audienceType: OWNERS, title: 'Price change' });
    const second = await sent();
    const list = await api('get', '/v1/platform/messages?limit=2', admin);
    expect(list.status).toBe(200);
    expect(list.body.data).toMatchObject([
      {
        id: second.id,
        audienceType: EVERYONE,
        title: 'Maintenance',
        body: 'Down on Sunday.',
        recipientCount: second.recipientCount,
        createdBy: { id: superAdmin.id },
      },
      { id: first.id, audienceType: OWNERS, title: 'Price change' },
    ]);
    const next = await api('get', '/v1/platform/messages?limit=1&page=2', admin);
    expect(next.body.data).toMatchObject([{ id: first.id }]);
    const [entry] = await readAuditRows<{ society_id: string | null; new_values: object }>(
      ownerDb,
      sql`action = 'platform_message.send' and entity_id = ${first.id}`,
    );
    expect(entry).toMatchObject({
      society_id: null,
      new_values: {
        audienceType: OWNERS,
        title: 'Price change',
        recipientCount: first.recipientCount,
      },
    });
  });

  it('keeps its rows for Super Admin alone, and never changed or removed by the app', async () => {
    await sent({ audienceType: OWNERS });
    // The app's own database user, acting as a Super Admin (1) or as an Owner (2).
    const database = t.app.get(DatabaseService);
    const as = <T>(roleCode: number, work: (tx: Tx) => Promise<T>) =>
      database.transaction({ personId: superAdmin.id, roleCode, societyId }, work);
    const read = (roleCode: number) =>
      as(roleCode, async (tx) => (await sql`select id from platform_messages`.execute(tx)).rows);

    expect((await read(1)).length).toBeGreaterThan(0);
    expect(await read(2)).toEqual([]);
    await expect(
      as(2, (tx) =>
        sql`insert into platform_messages (id, created_by, audience_type, title, body, recipient_count)
          values (${randomUUID()}, ${superAdmin.id}, 1, 'x', 'x', 0)`.execute(tx),
      ),
    ).rejects.toThrow(/row-level security/);
    for (const statement of [
      sql`update platform_messages set title = 'y'`,
      sql`delete from platform_messages`,
      sql`truncate platform_messages`,
    ]) {
      await expect(as(1, (tx) => statement.execute(tx))).rejects.toThrow(/permission denied/);
    }
  });

  it('refuses a bad request and anyone who is not a Super Admin', async () => {
    expect((await send({}, admin, null)).status).toBe(400);
    expect((await send({ audienceType: 4 })).status).toBe(400);
    expect((await send({ title: '   ' })).status).toBe(400);
    expect((await send({ body: 'x'.repeat(1001) })).status).toBe(400);
    expect((await send({}, owner.token)).status).toBe(403);
    expect((await api('get', '/v1/platform/messages', owner.token)).status).toBe(403);
    expect((await api('get', '/v1/platform/messages?sort=title', admin)).status).toBe(400);
  });
});
