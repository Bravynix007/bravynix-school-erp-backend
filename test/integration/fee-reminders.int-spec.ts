import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { FeeReminderRunner } from '../../src/modules/fees/index.js';
import { FeeReminderSweep } from '../../src/modules/fees/fee-reminder.sweep.js';
import { JobRunner } from '../../src/platform/jobs/index.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import {
  SchoolKit,
  succeeded,
  type SchoolStudent,
  type StudentPlace,
} from '../support/school-kit.js';
import { signInMobile } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');

const randomEmail = (host: string) => `${Math.random().toString(36).slice(2)}@${host}.test`;
const parentEmail = randomEmail('parent');
const otherParentEmail = randomEmail('parent');
const guardianOf = (email: string) => ({
  firstName: 'Ravi',
  relation: 1,
  phone: { countryCode: '91', number: '9845012345' },
  email,
  isPrimary: true,
  isEmergencyContact: true,
});

interface Notice {
  title: string;
  body: string;
  category: number;
  studentId: string | null;
  target: { type: number; id: string } | null;
}

const titles = (notices: Notice[]) => notices.map((notice) => notice.title).toSorted();

/** The fee reminders and the "payment recorded" notice (API design "As built (Phase 7 B7)", PRD 8.6). */
describe('fee reminders', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let jobs: JobRunner;
  let sweep: FeeReminderSweep;
  let owner: SignedInPerson;
  let parentToken: string;
  let otherParentToken: string;
  let societyId: string;
  let first: string;
  let diya: SchoolStudent;
  let eshan: SchoolStudent;

  const asOwner = () => ({
    societyId,
    institutionIds: [first],
    roleCode: 2,
    personId: owner.person,
  });
  const drain = async () => {
    while (await jobs.runNext()) {
      // the worker writes what the sweep and the payments queued
    }
  };
  const accountOf = async (student: SchoolStudent) =>
    (
      await database.transaction(asOwner(), (tx) =>
        sql<{ id: string }>`select a.id from student_fee_accounts a
          join student_enrolments e on e.id = a.student_enrolment_id
         where e.student_id = ${student.id}`.execute(tx),
      )
    ).rows[0]!.id;
  const pay = async (account: string, amount: string) => {
    const res = await request(t.app.getHttpServer())
      .post(`/v1/fee-accounts/${account}/payments`)
      .set('Authorization', `Bearer ${owner.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ amount, paidDate: '2026-05-20', paymentMode: 1 });
    succeeded(res as never, 201, 'payment');
    return (res.body as { data: { receipt: { id: string } } }).data.receipt.id;
  };
  const inbox = async (token: string): Promise<Notice[]> =>
    (await api('get', '/v1/notifications?tab=1&limit=50', token)).body.data as unknown as Notice[];
  const BASE = '2026-06-01T04:30:00.000Z';
  const sweepAndWrite = async () => {
    const queued = await sweep.run();
    await drain();
    return queued;
  };
  /** Sweeps on another day, and puts the clock back so the signed-in tokens still read the inbox. */
  const sweepOn = async (instant: string) => {
    t.clock.set(instant);
    try {
      await sweepAndWrite();
    } finally {
      t.clock.set(BASE);
    }
  };

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    // The inbox has a partition for each month from now on only; the test clock is in May and June.
    await sql`select maintenance.ensure_inbox_partitions(date '2026-05-01', 1)`.execute(ownerDb);
    t = await createTestApp({ imports: [FixtureModule] });
    database = t.app.get(DatabaseService);
    fixtures = new PlatformFixtures(t, ownerDb);
    api = apiCaller(t);
    kit = new SchoolKit(t, api);
    jobs = t.app.get(JobRunner);
    sweep = t.app.get(FeeReminderSweep);
  });

  afterAll(async () => {
    await sql`drop table if exists inbox_items_2026_05, inbox_items_2026_06`.execute(ownerDb);
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    t.clock.set(BASE);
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
    const year = await kit.year(owner.token, first, {
      startDate: '2026-04-01',
      endDate: '2027-03-31',
    });
    const classId = await kit.klass(owner.token, first, classes.find((c) => c.code === 'C09')!.id);
    const sectionA = await kit.section(
      owner.token,
      classId,
      sectionCodes.find((s) => s.code === 'A')!.id,
    );
    const place: StudentPlace = { academicYearId: year, classId, sectionId: sectionA };
    diya = await kit.student(owner.token, first, place, {
      firstName: 'Diya',
      guardians: [guardianOf(parentEmail)],
      enrolment: { ...place, rollNumber: '1' },
    });
    eshan = await kit.student(owner.token, first, place, {
      firstName: 'Eshan',
      guardians: [guardianOf(otherParentEmail)],
      enrolment: { ...place, rollNumber: '2' },
    });
    // Four instalments of 7500: overdue since 28 May, due on the test day (Monday 1 June), due in 3 days, and later.
    succeeded(
      await api('post', '/v1/fee-structures', owner.token, {
        institutionId: first,
        academicYearId: year,
        classId,
        applyTo: 1,
        categories: [{ categoryName: 'Tuition', amount: '30000.00', displayOrder: 0 }],
        instalments: [
          { instalmentNo: 1, dueDate: '2026-05-28' },
          { instalmentNo: 2, dueDate: '2026-06-01' },
          { instalmentNo: 3, dueDate: '2026-06-04' },
          { instalmentNo: 4, dueDate: '2026-07-10' },
        ],
      }),
      201,
      'fee structure',
    );
    parentToken = (await signInMobile(t, parentEmail)).accessToken;
    otherParentToken = (await signInMobile(t, otherParentEmail)).accessToken;
  });

  afterEach(async () => {
    await drain();
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  it('tells the guardian of an instalment due in 3 days, due today and overdue, each once, opening the Fees tab', async () => {
    const account = await accountOf(diya);
    expect(await sweepAndWrite()).toBeGreaterThanOrEqual(1);
    const notices = await inbox(parentToken);
    expect(titles(notices)).toEqual(['Fee due soon', 'Fee due today', 'Fee overdue']);
    expect(notices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: 'Fee due soon',
          body: "Diya's fee is due on 4 Jun 2026.",
          category: 5,
          studentId: diya.id,
          target: expect.objectContaining({ type: 6, id: account }),
        }),
        expect.objectContaining({ title: 'Fee due today', body: "Diya's fee is due today." }),
        expect.objectContaining({
          title: 'Fee overdue',
          body: "Diya's fee was due on 28 May 2026 and is not paid yet.",
        }),
      ]),
    );
    // The later instalment is not told of yet, and a guardian is told only of their own child.
    const eshanAccount = await accountOf(eshan);
    expect((await inbox(otherParentToken)).every((n) => n.target?.id === eshanAccount)).toBe(true);
  });

  it('writes nothing twice when the sweep runs again, and tells of an instalment that has become overdue the next day', async () => {
    await sweepAndWrite();
    await sweepAndWrite();
    expect(await inbox(parentToken)).toHaveLength(3);
    await sweepOn('2026-06-02T04:30:00.000Z');
    const notices = await inbox(parentToken);
    expect(notices).toHaveLength(4);
    // 1 June became overdue; 28 May was told of once, and the one due on 4 June is 2 days away.
    expect(
      notices
        .filter((n) => n.title === 'Fee overdue')
        .map((n) => n.body)
        .toSorted(),
    ).toEqual([
      "Diya's fee was due on 1 Jun 2026 and is not paid yet.",
      "Diya's fee was due on 28 May 2026 and is not paid yet.",
    ]);
    await sweepAndWrite();
    expect(await inbox(parentToken)).toHaveLength(4);
  });

  it('says nothing of an instalment that is paid', async () => {
    await pay(await accountOf(eshan), '22500.00');
    await drain();
    await sweepAndWrite();
    const eshansTitles = titles(await inbox(otherParentToken));
    expect(eshansTitles).toEqual(['Payment received']);
  });

  it('tells the guardians when a payment is recorded, opening the receipt, and names no amount', async () => {
    const receiptId = await pay(await accountOf(diya), '7500.00');
    await drain();
    const [notice] = await inbox(parentToken);
    expect(notice).toMatchObject({
      title: 'Payment received',
      body: 'A payment for Diya was recorded. The receipt is ready in Fees.',
      category: 5,
      studentId: diya.id,
      target: { type: 7, id: receiptId },
    });
    expect(await inbox(otherParentToken)).toEqual([]);
  });

  it('still reminds the parent of a student who left and owes', async () => {
    succeeded(await api('delete', `/v1/students/${diya.id}?reason=1`, owner.token), 200, 'leave');
    await sweepAndWrite();
    expect(titles(await inbox(parentToken))).toEqual([
      'Fee due soon',
      'Fee due today',
      'Fee overdue',
    ]);
  });

  it('does not remind the guardian of a child whose access is blocked, and does again once it is lifted', async () => {
    succeeded(await api('post', `/v1/students/${diya.id}/block`, owner.token), 200, 'block');
    await sweepAndWrite();
    expect(titles(await inbox(parentToken))).toEqual([]);
    // The sibling of another family is told as before.
    expect(titles(await inbox(otherParentToken)).length).toBeGreaterThan(0);
    succeeded(await api('post', `/v1/students/${diya.id}/unblock`, owner.token), 200, 'unblock');
    await sweepAndWrite();
    expect(titles(await inbox(parentToken))).toEqual([
      'Fee due soon',
      'Fee due today',
      'Fee overdue',
    ]);
  });

  it('does not remind anyone of the Institution while its students section is blocked', async () => {
    const admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const blocked = await api('post', '/v1/platform/access-blocks', admin, {
      section: 'students',
      societyId,
      institutionId: first,
      reason: 'Dues',
    });
    succeeded(blocked, 201, 'block students');
    await sweepAndWrite();
    expect(titles(await inbox(parentToken))).toEqual([]);
    expect(titles(await inbox(otherParentToken))).toEqual([]);
    const lifted = await api(
      'delete',
      `/v1/platform/access-blocks/${(blocked.body.data as { id: string }).id}`,
      admin,
    );
    succeeded(lifted, 200, 'lift');
    await sweepAndWrite();
    expect(titles(await inbox(parentToken))).toEqual([
      'Fee due soon',
      'Fee due today',
      'Fee overdue',
    ]);
  });

  /** Blocks a section of an Institution as the platform does; lifting it is the answer's `lift`. */
  const blockStudents = async (institutionId: string) => {
    const admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const blocked = await api('post', '/v1/platform/access-blocks', admin, {
      section: 'students',
      societyId,
      institutionId,
      reason: 'Dues',
    });
    succeeded(blocked, 201, 'block students');
    const id = (blocked.body.data as { id: string }).id;
    return async () =>
      succeeded(await api('delete', `/v1/platform/access-blocks/${id}`, admin), 200, 'lift');
  };

  it('does not remind the parent of a student who left while the students section is blocked, as the Fees tab is refused to them', async () => {
    succeeded(await api('delete', `/v1/students/${diya.id}?reason=1`, owner.token), 200, 'leave');
    const lift = await blockStudents(first);
    // The parent's only child has left, yet the block holds: the Fees tab answers 423.
    const tab = await api('get', `/v1/students/${diya.id}/fee-account`, parentToken);
    expect([tab.status, tab.body.code]).toEqual([423, 'SECTION_BLOCKED']);
    await sweepAndWrite();
    expect(titles(await inbox(parentToken))).toEqual([]);
    await lift();
    await sweepAndWrite();
    expect(titles(await inbox(parentToken))).toEqual([
      'Fee due soon',
      'Fee due today',
      'Fee overdue',
    ]);
  });

  it('is not stopped by a block on the students section of another Institution of the Society', async () => {
    const admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    const second = await kit.institution(owner.token, categoryId);
    const lift = await blockStudents(second);
    await sweepAndWrite();
    expect(titles(await inbox(parentToken))).toEqual([
      'Fee due soon',
      'Fee due today',
      'Fee overdue',
    ]);
    await lift();
  });

  it('counts the overdue students for the Owner and Admins on Mondays only', async () => {
    await pay(await accountOf(eshan), '22500.00');
    await drain();
    await sweepAndWrite();
    const monday = (await inbox(owner.token)).filter((n) => n.title === 'Fees overdue');
    expect(monday).toMatchObject([
      {
        body: '1 student has a fee overdue.',
        category: 5,
        studentId: null,
        target: expect.objectContaining({ type: 13, id: first }),
      },
    ]);
    await sweepOn('2026-06-02T04:30:00.000Z');
    expect((await inbox(owner.token)).filter((n) => n.title === 'Fees overdue')).toHaveLength(1);
    await sweepOn('2026-06-08T04:30:00.000Z');
    expect((await inbox(owner.token)).filter((n) => n.title === 'Fees overdue')).toHaveLength(2);
  });

  it('leaves a student whose record was made by mistake out of the weekly count, for the account is closed', async () => {
    // Both students owe an overdue instalment; Eshan's enrolment is cancelled, which closes the account.
    succeeded(await api('delete', `/v1/students/${eshan.id}?reason=2`, owner.token), 200, 'cancel');
    await sweepAndWrite();
    const monday = (await inbox(owner.token)).filter((n) => n.title === 'Fees overdue');
    expect(monday).toMatchObject([{ body: '1 student has a fee overdue.' }]);
  });

  it('queues nothing for an Institution that was deactivated, whatever is due in it', async () => {
    succeeded(
      await api('delete', `/v1/institutions/${first}`, owner.token),
      200,
      'deactivate Institution',
    );
    expect(await sweepAndWrite()).toBe(0);
    const queued = await sql<{ n: number }>`select count(*)::int as n from jobs
      where society_id = ${societyId} and kind = 'fees.send_reminders'`.execute(ownerDb);
    expect(queued.rows[0]!.n).toBe(0);
  });

  it('is queued by the worker once a day, between 8 in the morning and 9 at night in India', async () => {
    const runner = t.app.get(FeeReminderRunner);
    const run = vi.spyOn(sweep, 'run');
    t.clock.set('2026-06-03T02:29:00.000Z');
    await runner.tick();
    expect(run).not.toHaveBeenCalled();
    t.clock.set('2026-06-03T02:30:00.000Z');
    await runner.tick();
    await runner.tick();
    expect(run).toHaveBeenCalledTimes(1);
    // 9 at night and after is not a time to wake a phone: the next morning's sweep takes up what is owed.
    t.clock.set('2026-06-03T15:30:00.000Z');
    await runner.tick();
    t.clock.set('2026-06-04T15:30:00.000Z');
    await runner.tick();
    expect(run).toHaveBeenCalledTimes(1);
    await drain();
    t.clock.set(BASE);
    expect(titles(await inbox(parentToken))).toContain('Fee overdue');
    run.mockRestore();
  });
});
