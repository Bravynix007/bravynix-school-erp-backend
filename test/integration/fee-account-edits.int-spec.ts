import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql, type RawBuilder } from 'kysely';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { FixtureModule } from '../support/fixture.module.js';
import { readAuditRows } from '../support/audit-rows.js';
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

const categories = (...rows: [string, string, string?][]) =>
  rows.map(([categoryName, amount, discountAmount], displayOrder) => ({
    categoryName,
    amount,
    ...(discountAmount === undefined ? {} : { discountAmount }),
    displayOrder,
  }));

const parentEmail = `${Math.random().toString(36).slice(2)}@parent.test`;
const guardian = {
  firstName: 'Ravi',
  relation: 1,
  phone: { countryCode: '91', number: '9845012345' },
  email: parentEmail,
  isPrimary: true,
  isEmergencyContact: true,
};

interface Account {
  id: string;
  version: number;
  summary: { totalPayableAmount: string; paidAmount: string; balanceAmount: string };
  breakdown: {
    lines: {
      categoryId: string;
      categoryName: string;
      studentDiscountAmount: string;
      netAmount: string;
    }[];
    baseAmount: string;
    categoryDiscountAmount: string;
    additionalConcessionAmount: string;
    concessionNote?: string | null;
  };
  instalments: { instalmentNo: number; amountDue: string; amountPaid: string }[];
}

const amounts = (account: Account) => account.instalments.map((entry) => entry.amountDue);

const account = (res: { body: { data?: unknown } }) => res.body.data as unknown as Account;
const codeOf = (res: { status: number; body: { code?: string } }) => [res.status, res.body.code];
const fieldsOf = (res: { body: { errors?: { field: string; code: string }[] } }) =>
  Object.fromEntries((res.body.errors ?? []).map((e) => [e.field, e.code]));
const four = (...values: string[]) => ({
  instalments: values.map((amountDue, index) => ({ instalmentNo: index + 1, amountDue })),
});

/** FEE-08 to FEE-11 (API design "As built (Phase 7 B4)"): what an admin changes on one student's account. */
describe('fee account edits', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let admin: string;
  let owner: SignedInPerson;
  let firstAdmin: SignedInPerson;
  let secondAdmin: SignedInPerson;
  let otherOwner: SignedInPerson;
  let teacherToken: string;
  let parentToken: string;
  let societyId: string;
  let first: string;
  let year: string;
  let classId: string;
  let nineA: StudentPlace;
  let diya: SchoolStudent;
  let eshan: SchoolStudent;
  let tuition: string;
  let transport: string;

  const asOwner = () => ({
    societyId,
    institutionIds: [first],
    roleCode: 2,
    personId: owner.person,
  });
  const run = <Row>(query: RawBuilder<Row>) =>
    database.transaction(asOwner(), (tx) => query.execute(tx));
  const accountId = async (student: SchoolStudent) =>
    (
      await run(
        sql<{ id: string }>`select a.id from student_fee_accounts a
          join student_enrolments e on e.id = a.student_enrolment_id
         where e.student_id = ${student.id}`,
      )
    ).rows[0]!.id;
  const stored = async (student: SchoolStudent) =>
    (
      await run(
        sql<{
          version: number;
          total_payable_amount: string;
          additional_concession_amount: string;
          concession_note: string | null;
          account_status: number;
        }>`select a.* from student_fee_accounts a
          join student_enrolments e on e.id = a.student_enrolment_id
         where e.student_id = ${student.id}`,
      )
    ).rows[0]!;
  /** Takes a payment on the account as the payment endpoint will (B5): a receipt, the total and one instalment (the first unless told). */
  const pay = async (student: SchoolStudent, amount: string, instalmentNo = 1) => {
    const id = await accountId(student);
    await run(
      sql`insert into fee_receipts
            (society_id, institution_id, academic_year_id, fee_account_id, receipt_no, receipt_seq, amount,
             paid_date, payment_mode, receipt_snapshot, created_by, updated_by)
          values (${societyId}, ${first}, ${year}, ${id}, ${`T/${randomUUID().slice(0, 8)}`},
                  ${Math.floor(Math.random() * 1_000_000)}, ${amount}, '2026-05-20', 1,
                  '{}'::jsonb, ${owner.person}, ${owner.person})`,
    );
    await run(
      sql`update student_fee_accounts set paid_amount = paid_amount + ${amount}::numeric where id = ${id}`,
    );
    await run(
      sql`update student_fee_instalments set amount_paid = amount_paid + ${amount}::numeric
           where fee_account_id = ${id} and instalment_no = ${instalmentNo}`,
    );
  };
  const audit = (id: string) =>
    readAuditRows<{
      action: string;
      old_values: Record<string, unknown> | null;
      new_values: Record<string, unknown> | null;
    }>(ownerDb, sql`entity_id = ${id}`);

  const concession = (id: string, fields: object, token = owner.token) =>
    api('put', `/v1/fee-accounts/${id}/concession`, token, fields);
  const revert = (id: string, query = '', token = owner.token) =>
    api('delete', `/v1/fee-accounts/${id}/concession${query}`, token);
  const discount = (id: string, categoryId: string, fields: object, token = owner.token) =>
    api('put', `/v1/fee-accounts/${id}/lines/${categoryId}/discount`, token, fields);
  const instalments = (id: string, fields: object, token = owner.token) =>
    api('put', `/v1/fee-accounts/${id}/instalments`, token, fields);
  /**
   * Starts `work` while another transaction holds the class lock of the year, and releases it a moment later.
   * Answers whether `work` was still waiting when the lock was released, which it is only if it asked for the lock.
   */
  const waitsForClassLock = async (work: () => Promise<unknown>) => {
    let pending: Promise<unknown> = Promise.resolve();
    let doneWhileHeld = false;
    await database.transaction(asOwner(), async (tx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`fees:${first}:${year}:${classId}`}, 0))`.execute(
        tx,
      );
      let held = true;
      pending = (async () => {
        await work();
        doneWhileHeld = held;
      })();
      await new Promise((resolve) => setTimeout(resolve, 800));
      held = false;
    });
    await pending;
    return !doneWhileHeld;
  };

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
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    await clearLoginState(ownerDb);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    const classes = await kit.masters(admin, 'predefined-classes');
    const sectionCodes = await kit.masters(admin, 'predefined-sections');
    societyId = await kit.society(admin);
    owner = await fixtures.owner(societyId);
    first = await kit.institution(owner.token, categoryId);
    const second = await kit.institution(owner.token, categoryId);
    firstAdmin = await fixtures.institutionAdmin(societyId, [first]);
    secondAdmin = await fixtures.institutionAdmin(societyId, [second]);
    otherOwner = await fixtures.owner(await kit.society(admin));
    const teacher = await kit.staff(owner.token, first, categoryId);
    teacherToken = await kit.actingAs(teacher.person.email, 4, societyId);
    year = await kit.year(owner.token, first, { startDate: '2026-04-01', endDate: '2027-03-31' });
    classId = await kit.klass(owner.token, first, classes.find((c) => c.code === 'C09')!.id);
    const sectionA = await kit.section(
      owner.token,
      classId,
      sectionCodes.find((s) => s.code === 'A')!.id,
    );
    nineA = { academicYearId: year, classId, sectionId: sectionA };
    diya = await kit.student(owner.token, first, nineA, {
      firstName: 'Diya',
      guardians: [guardian],
      enrolment: { ...nineA, rollNumber: '1' },
    });
    eshan = await kit.student(owner.token, first, nineA, {
      firstName: 'Eshan',
      enrolment: { ...nineA, rollNumber: '2' },
    });
    const res = await api('post', '/v1/fee-structures', owner.token, {
      institutionId: first,
      academicYearId: year,
      classId,
      applyTo: 1,
      categories: categories(['Tuition', '30000.00', '2000.00'], ['Transport', '12000.00']),
      instalments: [
        { instalmentNo: 1, dueDate: '2026-05-10' },
        { instalmentNo: 2, dueDate: '2026-06-02' },
        { instalmentNo: 3, dueDate: '2026-06-20' },
        { instalmentNo: 4, dueDate: '2026-12-15' },
      ],
    });
    const made = succeeded(res, 201, 'fee structure').body.data as unknown as {
      categories: { id: string; categoryName: string }[];
    };
    tuition = made.categories.find((c) => c.categoryName === 'Tuition')!.id;
    transport = made.categories.find((c) => c.categoryName === 'Transport')!.id;
    parentToken = (await signInMobile(t, parentEmail)).accessToken;
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('FEE-08 set the concession', () => {
    it('takes the concession off the total, splits the instalments again, and audits the change', async () => {
      const id = await accountId(diya);
      const res = await concession(id, {
        version: 1,
        additionalConcessionAmount: '5000.00',
        concessionNote: ' Sibling concession ',
      });
      expect([res.status, res.body.code]).toEqual([200, 'OK']);
      const data = account(res);
      expect(data).toMatchObject({
        id,
        version: 2,
        summary: { totalPayableAmount: '35000.00', paidAmount: '0.00', balanceAmount: '35000.00' },
        breakdown: {
          baseAmount: '42000.00',
          categoryDiscountAmount: '2000.00',
          additionalConcessionAmount: '5000.00',
          concessionNote: 'Sibling concession',
        },
      });
      expect(amounts(data)).toEqual(['8750.00', '8750.00', '8750.00', '8750.00']);
      expect(await stored(eshan)).toMatchObject({ version: 1, total_payable_amount: '40000.00' });
      const entries = await audit(id);
      expect(entries.at(-1)).toMatchObject({ action: 'fee_account.concession_set' });
      expect(entries.at(-1)!.old_values).toMatchObject({ total_payable_amount: '40000.00' });
      expect(entries.at(-1)!.new_values).toMatchObject({
        additional_concession_amount: '5000.00',
        concession_note: 'Sibling concession',
        total_payable_amount: '35000.00',
      });
    });

    it('shows the note to an admin and the parent only the figures', async () => {
      const id = await accountId(diya);
      await concession(id, {
        version: 1,
        additionalConcessionAmount: '5000.00',
        concessionNote: 'Staff child',
      });
      const asParent = await api('get', `/v1/students/${diya.id}/fee-account`, parentToken);
      expect(asParent.body.data).toMatchObject({
        summary: { totalPayableAmount: '35000.00' },
        breakdown: { additionalConcessionAmount: '5000.00' },
      });
      expect((asParent.body.data as unknown as Account).breakdown).not.toHaveProperty(
        'concessionNote',
      );
      const asAdmin = await api('get', `/v1/students/${diya.id}/fee-account`, owner.token);
      expect((asAdmin.body.data as unknown as Account).breakdown.concessionNote).toBe(
        'Staff child',
      );
    });

    it('takes at most what the lines leave to pay (422 DISCOUNT_EXCEEDS_TOTAL), and writes nothing when it refuses', async () => {
      const id = await accountId(diya);
      const over = await concession(id, { version: 1, additionalConcessionAmount: '40000.01' });
      expect(codeOf(over)).toEqual([422, 'DISCOUNT_EXCEEDS_TOTAL']);
      expect(over.body.errors).toMatchObject([
        {
          field: 'additionalConcessionAmount',
          code: 'DISCOUNT_EXCEEDS_TOTAL',
          params: { max: '40000.00' },
        },
      ]);
      expect(await stored(diya)).toMatchObject({ version: 1, total_payable_amount: '40000.00' });
      const all = await concession(id, { version: 1, additionalConcessionAmount: '40000.00' });
      expect(account(all).summary.totalPayableAmount).toBe('0.00');
      expect(amounts(account(all))).toEqual(['0.00', '0.00', '0.00', '0.00']);
    });

    it('keeps an instalment amount the admin set while the new total allows it', async () => {
      const id = await accountId(diya);
      expect(
        (
          await instalments(id, {
            version: 1,
            instalments: [
              { instalmentNo: 1, amountDue: '20000.00' },
              { instalmentNo: 2, amountDue: '10000.00' },
              { instalmentNo: 3, amountDue: '5000.00' },
              { instalmentNo: 4, amountDue: '5000.00' },
            ],
          })
        ).status,
      ).toBe(200);
      const res = await concession(id, { version: 2, additionalConcessionAmount: '5000.00' });
      // 40000 less 5000: the amounts set stay, and the rest is split so the total holds.
      expect(amounts(account(res)).reduce((sum, value) => sum + Number(value), 0)).toBe(35000);
      expect(amounts(account(res))[0]).toBe('20000.00');
    });

    it('refuses a total below what the student has paid (422 WOULD_OVERPAY)', async () => {
      await pay(diya, '9000.00');
      const id = await accountId(diya);
      const { version } = await stored(diya);
      const res = await concession(id, { version, additionalConcessionAmount: '33000.00' });
      expect(codeOf(res)).toEqual([422, 'WOULD_OVERPAY']);
      expect(res.body.data).toMatchObject({ studentEnrolmentIds: [expect.any(String)] });
      expect((await stored(diya)).version).toBe(version);
      const oneBelow = await concession(id, { version, additionalConcessionAmount: '31000.01' });
      expect(codeOf(oneBelow)).toEqual([422, 'WOULD_OVERPAY']);
      const exactly = await concession(id, { version, additionalConcessionAmount: '31000.00' });
      expect(account(exactly).summary).toMatchObject({
        totalPayableAmount: '9000.00',
        paidAmount: '9000.00',
        balanceAmount: '0.00',
      });
    });

    it('writes nothing for a request that changes nothing, and drops the note with a concession of nothing', async () => {
      const id = await accountId(diya);
      const same = await concession(id, { version: 1, additionalConcessionAmount: '0.00' });
      expect([same.status, account(same).version]).toEqual([200, 1]);
      expect(await audit(id)).toEqual([]);
      await concession(id, {
        version: 1,
        additionalConcessionAmount: '1000.00',
        concessionNote: 'Merit',
      });
      const again = await concession(id, {
        version: 2,
        additionalConcessionAmount: '1000.00',
        concessionNote: 'Merit',
      });
      expect(account(again).version).toBe(2);
      // The same amount with another note is a change.
      const reworded = await concession(id, {
        version: 2,
        additionalConcessionAmount: '1000.00',
        concessionNote: 'Merit scholarship',
      });
      expect(account(reworded)).toMatchObject({
        version: 3,
        breakdown: { concessionNote: 'Merit scholarship' },
      });
      const cleared = await concession(id, {
        version: 3,
        additionalConcessionAmount: '0.00',
        concessionNote: 'Merit',
      });
      expect(account(cleared)).toMatchObject({
        version: 4,
        breakdown: { additionalConcessionAmount: '0.00', concessionNote: null },
      });
      expect((await audit(id)).map((entry) => entry.action)).toEqual([
        'fee_account.concession_set',
        'fee_account.concession_set',
        'fee_account.concession_set',
      ]);
    });

    it('refuses what is not a concession (400)', async () => {
      const id = await accountId(diya);
      const cases: [object, Record<string, string>][] = [
        [{}, { version: 'REQUIRED', additionalConcessionAmount: 'REQUIRED' }],
        [
          { version: 1, additionalConcessionAmount: 5000 },
          { additionalConcessionAmount: 'INVALID_TYPE' },
        ],
        [
          { version: 1, additionalConcessionAmount: '5000' },
          { additionalConcessionAmount: 'INVALID_FORMAT' },
        ],
        [
          { version: 1, additionalConcessionAmount: '-1.00' },
          { additionalConcessionAmount: 'INVALID_FORMAT' },
        ],
        [
          { version: 1, additionalConcessionAmount: '1.00', concessionNote: '   ' },
          { concessionNote: 'TOO_SHORT' },
        ],
        [
          { version: 1, additionalConcessionAmount: '1.00', concessionNote: 'x'.repeat(501) },
          { concessionNote: 'TOO_LONG' },
        ],
        [
          { version: 1, additionalConcessionAmount: '1.00', status: 0 },
          { status: 'FIELD_NOT_ALLOWED' },
        ],
      ];
      for (const [fields, expected] of cases) {
        const res = await concession(id, fields);
        expect([res.status, fieldsOf(res)]).toEqual([400, expected]);
      }
      expect((await stored(diya)).version).toBe(1);
    });
  });

  describe('FEE-09 revert the concession', () => {
    it('takes the concession and its note off and restores the total', async () => {
      const id = await accountId(diya);
      await concession(id, {
        version: 1,
        additionalConcessionAmount: '5000.00',
        concessionNote: 'Sibling',
      });
      const res = await revert(id, '?version=2');
      expect(account(res)).toMatchObject({
        version: 3,
        summary: { totalPayableAmount: '40000.00' },
        breakdown: { additionalConcessionAmount: '0.00', concessionNote: null },
      });
      expect(amounts(account(res))).toEqual(['10000.00', '10000.00', '10000.00', '10000.00']);
      const entries = await audit(id);
      expect(entries.at(-1)).toMatchObject({ action: 'fee_account.concession_reverted' });
      expect(entries.at(-1)!.old_values).toMatchObject({ additional_concession_amount: '5000.00' });
    });

    it('needs the version in the query (400), takes a stale one as a conflict, and a revert of nothing writes nothing', async () => {
      const id = await accountId(diya);
      const none = await revert(id);
      expect([none.status, fieldsOf(none)]).toEqual([400, { version: expect.any(String) }]);
      expect((await revert(id, '?version=abc')).status).toBe(400);
      expect(codeOf(await revert(id, '?version=9'))).toEqual([409, 'VERSION_CONFLICT']);
      const nothing = await revert(id, '?version=1');
      expect([nothing.status, account(nothing).version]).toEqual([200, 1]);
      expect(await audit(id)).toEqual([]);
    });
  });

  describe('FEE-10 a discount on one category for this student', () => {
    it('takes the discount off that category and the total, and leaves the other students alone', async () => {
      const id = await accountId(diya);
      const res = await discount(id, transport, { version: 1, discountAmount: '500.00' });
      expect(res.status).toBe(200);
      const data = account(res);
      expect(data.version).toBe(2);
      expect(data.summary.totalPayableAmount).toBe('39500.00');
      expect(data.breakdown.categoryDiscountAmount).toBe('2500.00');
      expect(
        data.breakdown.lines.map((line) => [
          line.categoryName,
          line.studentDiscountAmount,
          line.netAmount,
        ]),
      ).toEqual([
        ['Tuition', '0.00', '28000.00'],
        ['Transport', '500.00', '11500.00'],
      ]);
      expect(await stored(eshan)).toMatchObject({ version: 1, total_payable_amount: '40000.00' });
      const entries = await audit(id);
      expect(entries.at(-1)).toMatchObject({ action: 'fee_account.category_discount_set' });
      expect(entries.at(-1)!.new_values).toMatchObject({
        student_discounts: { Transport: '500.00' },
        total_payable_amount: '39500.00',
      });
      const back = await discount(id, transport, { version: 2, discountAmount: '0.00' });
      expect(account(back).summary.totalPayableAmount).toBe('40000.00');
    });

    it('takes at most what the category still costs, and what the account has left to pay', async () => {
      const id = await accountId(diya);
      const over = await discount(id, transport, { version: 1, discountAmount: '12000.01' });
      expect(codeOf(over)).toEqual([422, 'DISCOUNT_EXCEEDS_TOTAL']);
      expect(over.body.errors).toMatchObject([
        { field: 'discountAmount', code: 'DISCOUNT_EXCEEDS_TOTAL', params: { max: '12000.00' } },
      ]);
      // Tuition costs 28000 after its own discount; 38000 of concession leaves 2000 to pay.
      await concession(id, { version: 1, additionalConcessionAmount: '38000.00' });
      const left = await discount(id, tuition, { version: 2, discountAmount: '2000.01' });
      expect(left.body.errors).toMatchObject([{ params: { max: '2000.00' } }]);
      const all = await discount(id, tuition, { version: 2, discountAmount: '2000.00' });
      expect(account(all).summary.totalPayableAmount).toBe('0.00');
      expect((await stored(diya)).version).toBe(3);
    });

    it('refuses a total below what was paid (422 WOULD_OVERPAY), and a category the account does not have (404)', async () => {
      await pay(diya, '9000.00');
      const id = await accountId(diya);
      const { version } = await stored(diya);
      await concession(id, { version, additionalConcessionAmount: '30000.00' });
      const res = await discount(id, transport, {
        version: version + 1,
        discountAmount: '2000.00',
      });
      expect(codeOf(res)).toEqual([422, 'WOULD_OVERPAY']);
      const unknown = '0192f3b0-0000-7000-8000-00000000ffff';
      const none = await discount(id, unknown, { version: version + 1, discountAmount: '1.00' });
      expect(none.status).toBe(404);
    });

    it('writes nothing when the discount is what it was, and refuses what is not a discount (400)', async () => {
      const id = await accountId(diya);
      const same = await discount(id, transport, { version: 1, discountAmount: '0.00' });
      expect([same.status, account(same).version]).toEqual([200, 1]);
      expect(await audit(id)).toEqual([]);
      const res = await discount(id, transport, { version: 1, discountAmount: 5 });
      expect([res.status, fieldsOf(res)]).toEqual([400, { discountAmount: 'INVALID_TYPE' }]);
      expect((await discount(id, 'nope', { version: 1, discountAmount: '1.00' })).status).toBe(404);
    });

    it('carries the discount over when the structure is edited', async () => {
      const id = await accountId(diya);
      await discount(id, transport, { version: 1, discountAmount: '500.00' });
      const structureId = (
        await run(
          sql<{
            id: string;
          }>`select fee_structure_id as id from student_fee_accounts where id = ${id}`,
        )
      ).rows[0]!.id;
      const read = await api('get', `/v1/fee-structures/${structureId}`, owner.token);
      const sent = read.body.data as unknown as {
        version: number;
        categories: { id: string; categoryName: string; amount: string; discountAmount: string }[];
      };
      const res = await api('patch', `/v1/fee-structures/${structureId}`, owner.token, {
        version: sent.version,
        categories: sent.categories.map((category, displayOrder) => ({
          ...category,
          displayOrder,
          amount: category.categoryName === 'Transport' ? '13000.00' : category.amount,
        })),
      });
      expect(res.status).toBe(200);
      expect((await stored(diya)).total_payable_amount).toBe('40500.00');
    });
  });

  describe('FEE-11 the instalment amounts', () => {
    it('sets the amount of each instalment, and audits the change', async () => {
      const id = await accountId(diya);
      const res = await instalments(id, {
        version: 1,
        ...four('5000.00', '5000.00', '5000.00', '25000.00'),
      });
      expect(res.status).toBe(200);
      expect(account(res).version).toBe(2);
      expect(amounts(account(res))).toEqual(['5000.00', '5000.00', '5000.00', '25000.00']);
      const entries = await audit(id);
      expect(entries.at(-1)).toMatchObject({ action: 'fee_account.instalments_set' });
      expect(entries.at(-1)!.old_values).toMatchObject({
        instalment_amounts: { '1': '10000.00', '4': '10000.00' },
      });
      expect(entries.at(-1)!.new_values).toMatchObject({
        instalment_amounts: { '1': '5000.00', '4': '25000.00' },
      });
    });

    it('moves the paid share of an instalment whose amount stays as it was, so the shares still add up to what was paid', async () => {
      const id = await accountId(diya);
      await instalments(id, { version: 1, ...four('5000.00', '5000.00', '5000.00', '25000.00') });
      await pay(diya, '5000.00');
      await pay(diya, '2000.00', 2);
      const { version } = await stored(diya);
      const res = await instalments(id, {
        version,
        ...four('6000.00', '5000.00', '4000.00', '25000.00'),
      });
      expect(res.status).toBe(200);
      expect(account(res).instalments.map((entry) => entry.amountPaid)).toEqual([
        '6000.00',
        '1000.00',
        '0.00',
        '0.00',
      ]);
      expect(account(res).summary.paidAmount).toBe('7000.00');
      const rows = await run(
        sql<{ paid: string }>`select coalesce(sum(amount_paid), 0)::text as paid
          from student_fee_instalments where fee_account_id = ${id}`,
      );
      expect(rows.rows[0]!.paid).toBe('7000.00');
    });

    it('refuses amounts that do not add up to the total (422 INSTALMENTS_DONT_ADD_UP, expected)', async () => {
      const id = await accountId(diya);
      const res = await instalments(id, {
        version: 1,
        ...four('5000.00', '5000.00', '5000.00', '25000.01'),
      });
      expect(codeOf(res)).toEqual([422, 'INSTALMENTS_DONT_ADD_UP']);
      expect(res.body.errors).toMatchObject([
        { field: 'instalments', code: 'INSTALMENTS_DONT_ADD_UP', params: { expected: '40000.00' } },
      ]);
      expect(
        amounts(
          account(
            await instalments(id, { version: 1, ...four('0.00', '0.00', '0.00', '40000.00') }),
          ),
        ),
      ).toEqual(['0.00', '0.00', '0.00', '40000.00']);
    });

    it('needs every instalment of the account once, and none that is not its own (400)', async () => {
      const id = await accountId(diya);
      const short = await instalments(id, {
        version: 1,
        instalments: [{ instalmentNo: 1, amountDue: '40000.00' }],
      });
      expect([short.status, fieldsOf(short)]).toEqual([400, { instalments: 'INVALID_VALUE' }]);
      const wrong = await instalments(id, {
        version: 1,
        instalments: [
          { instalmentNo: 1, amountDue: '10000.00' },
          { instalmentNo: 1, amountDue: '10000.00' },
          { instalmentNo: 2, amountDue: '10000.00' },
          { instalmentNo: 9, amountDue: '10000.00' },
        ],
      });
      expect(fieldsOf(wrong)).toEqual({
        'instalments[1].instalmentNo': 'INVALID_VALUE',
        'instalments[3].instalmentNo': 'INVALID_VALUE',
      });
      const bad = await instalments(id, { version: 1, instalments: [] });
      expect(fieldsOf(bad)).toEqual({ instalments: 'TOO_FEW' });
      expect((await stored(diya)).version).toBe(1);
    });

    it('fills what was paid into the oldest instalments first', async () => {
      await pay(diya, '9000.00');
      const id = await accountId(diya);
      const res = await instalments(id, {
        version: (await stored(diya)).version,
        ...four('5000.00', '5000.00', '5000.00', '25000.00'),
      });
      expect(account(res).instalments.map((entry) => entry.amountPaid)).toEqual([
        '5000.00',
        '4000.00',
        '0.00',
        '0.00',
      ]);
    });

    it('writes nothing for the amounts it already has', async () => {
      const id = await accountId(diya);
      const res = await instalments(id, {
        version: 1,
        ...four('10000.00', '10000.00', '10000.00', '10000.00'),
      });
      expect([res.status, account(res).version]).toEqual([200, 1]);
      expect(await audit(id)).toEqual([]);
    });
  });

  describe('every edit', () => {
    it('refuses a stale version (409 VERSION_CONFLICT with the current one)', async () => {
      const id = await accountId(diya);
      await concession(id, { version: 1, additionalConcessionAmount: '1000.00' });
      const stale = await concession(id, { version: 1, additionalConcessionAmount: '2000.00' });
      expect(codeOf(stale)).toEqual([409, 'VERSION_CONFLICT']);
      expect(stale.body.data).toMatchObject({ currentVersion: 2 });
      expect(codeOf(await discount(id, transport, { version: 1, discountAmount: '1.00' }))).toEqual(
        [409, 'VERSION_CONFLICT'],
      );
      expect(
        codeOf(
          await instalments(id, {
            version: 1,
            instalments: [{ instalmentNo: 1, amountDue: '1.00' }],
          }),
        ),
      ).toEqual([409, 'VERSION_CONFLICT']);
    });

    it('refuses a closed account (404), and a closed academic year (422 REFERENCE_INACTIVE)', async () => {
      const id = await accountId(diya);
      await run(sql`update student_fee_accounts set account_status = 0 where id = ${id}`);
      expect(
        (await concession(id, { version: 1, additionalConcessionAmount: '1.00' })).status,
      ).toBe(404);
      expect((await revert(id, '?version=1')).status).toBe(404);
      await run(sql`update student_fee_accounts set account_status = 1 where id = ${id}`);
      await run(sql`update academic_years set is_current = false, status = 0 where id = ${year}`);
      const { version } = await stored(diya);
      const res = await concession(id, { version, additionalConcessionAmount: '1.00' });
      expect([res.status, fieldsOf(res)]).toEqual([422, { academicYearId: 'REFERENCE_INACTIVE' }]);
      expect((await stored(diya)).version).toBe(version);
    });

    it('lets an Institution Admin edit, and refuses a teacher and a parent (403), others (404)', async () => {
      const id = await accountId(diya);
      const body = { version: 1, additionalConcessionAmount: '100.00' };
      expect((await concession(id, body, teacherToken)).status).toBe(403);
      expect((await concession(id, body, parentToken)).status).toBe(403);
      expect((await revert(id, '?version=1', parentToken)).status).toBe(403);
      expect((await concession(id, body, secondAdmin.token)).status).toBe(404);
      expect((await concession(id, body, otherOwner.token)).status).toBe(404);
      expect((await concession('0192f3b0-0000-7000-8000-00000000ffff', body)).status).toBe(404);
      expect((await concession('not-an-id', body)).status).toBe(404);
      expect((await concession(id, body, firstAdmin.token)).status).toBe(200);
    });

    it('waits for the class lock, so an edit cannot meet an admission or a structure change halfway', async () => {
      const id = await accountId(diya);
      expect(
        await waitsForClassLock(() =>
          concession(id, { version: 1, additionalConcessionAmount: '100.00' }),
        ),
      ).toBe(true);
    });

    it('lets two edits with the same version finish one after the other (200 and 409)', async () => {
      const id = await accountId(diya);
      const results = await Promise.all([
        concession(id, { version: 1, additionalConcessionAmount: '1000.00' }),
        concession(id, { version: 1, additionalConcessionAmount: '2000.00' }),
      ]);
      expect(results.map((res) => res.status).toSorted()).toEqual([200, 409]);
      expect((await stored(diya)).version).toBe(2);
    });

    it('lets an edit and a structure edit at once both finish, with the account right', async () => {
      const id = await accountId(diya);
      const structureId = (
        await run(
          sql<{
            id: string;
          }>`select fee_structure_id as id from student_fee_accounts where id = ${id}`,
        )
      ).rows[0]!.id;
      const read = (await api('get', `/v1/fee-structures/${structureId}`, owner.token)).body
        .data as unknown as {
        version: number;
        categories: { id: string; categoryName: string; amount: string; discountAmount: string }[];
      };
      const [mine, theirs] = await Promise.all([
        concession(id, { version: 1, additionalConcessionAmount: '5000.00' }),
        api('patch', `/v1/fee-structures/${structureId}`, owner.token, {
          version: read.version,
          categories: read.categories.map((category, displayOrder) => ({
            ...category,
            displayOrder,
            amount: category.categoryName === 'Transport' ? '13000.00' : category.amount,
          })),
        }),
      ]);
      expect(theirs.status).toBe(200);
      // The edit of the structure raised the account's version when it ran first: then the concession is stale.
      expect([200, 409]).toContain(mine.status);
      const now = await stored(diya);
      expect(now.total_payable_amount).toBe(mine.status === 200 ? '36000.00' : '41000.00');
    });
  });
});
