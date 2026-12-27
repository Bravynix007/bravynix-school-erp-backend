import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql, type RawBuilder } from 'kysely';
import request from 'supertest';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { NumberSequenceService } from '../../src/platform/numbering/index.js';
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

const parentEmail = `${Math.random().toString(36).slice(2)}@parent.test`;
const guardian = {
  firstName: 'Ravi',
  relation: 1,
  phone: { countryCode: '91', number: '9845012345' },
  email: parentEmail,
  isPrimary: true,
  isEmergencyContact: true,
};

interface Outcome {
  receipt: {
    id: string;
    feeAccountId: string;
    receiptNo: string;
    amount: string;
    paidDate: string;
    paymentMode: number;
    referenceNo: string | null;
    note: string | null;
    proofFileId: string | null;
    receiptStatus: number;
    cancelledAt: string | null;
    cancelReason: string | null;
    isPdfReady: boolean;
  };
  account: {
    version: number;
    summary: {
      totalPayableAmount: string;
      paidAmount: string;
      balanceAmount: string;
      paymentStatus: number;
    };
    instalments: { instalmentNo: number; amountDue: string; amountPaid: string; status: string }[];
  };
}

const outcome = (res: { body: { data?: unknown } }) => res.body.data as unknown as Outcome;
const codeOf = (res: { status: number; body: { code?: string } }) => [res.status, res.body.code];
const fieldsOf = (res: { body: { errors?: { field: string; code: string }[] } }) =>
  Object.fromEntries((res.body.errors ?? []).map((e) => [e.field, e.code]));
const paidOf = (data: Outcome) => data.account.instalments.map((entry) => entry.amountPaid);

const paymentBody = (fields: object = {}) => ({
  amount: '12000.00',
  paidDate: '2026-05-20',
  paymentMode: 1,
  ...fields,
});

/** FEE-12 to FEE-14 (API design 10.20, 10.21, "As built (Phase 7 B5)"): paying an account and the receipts it makes. */
describe('fee payments and receipts', () => {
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
  let code: string;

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
  const stored = async (id: string) =>
    (
      await run(
        sql<{
          version: number;
          paid_amount: string;
          balance_amount: string;
          payment_status: number;
        }>`select version, paid_amount, balance_amount, payment_status from student_fee_accounts where id = ${id}`,
      )
    ).rows[0]!;
  const receiptRows = async (id: string) =>
    (
      await run(
        sql<{
          id: string;
          receipt_no: string;
          receipt_seq: number;
          receipt_status: number;
          note: string | null;
          receipt_snapshot: Record<string, unknown>;
          proof_file_id: string | null;
        }>`select id, receipt_no, receipt_seq, receipt_status, note, receipt_snapshot, proof_file_id
             from fee_receipts where fee_account_id = ${id} order by receipt_seq`,
      )
    ).rows;
  const sequences = async () =>
    (
      await run(
        sql<{
          period_key: string;
          prefix: string;
          next_value: string;
        }>`select period_key, prefix, next_value
          from number_sequences where institution_id = ${first} and sequence_type = 1`,
      )
    ).rows;
  const audit = (id: string) =>
    readAuditRows<{
      action: string;
      old_values: Record<string, unknown> | null;
      new_values: Record<string, unknown> | null;
    }>(ownerDb, sql`entity_id = ${id}`);

  /** FEE-12 with a fresh key unless one is given; `key: null` sends none. */
  const pay = (
    id: string,
    fields: object = {},
    options: { token?: string; key?: string | null; language?: string } = {},
  ) => {
    let req = request(t.app.getHttpServer())
      .post(`/v1/fee-accounts/${id}/payments`)
      .set('Authorization', `Bearer ${options.token ?? owner.token}`)
      .set('Accept-Language', options.language ?? 'en');
    if (options.key !== null) req = req.set('Idempotency-Key', options.key ?? randomUUID());
    return req.send(paymentBody(fields)).then((res) => ({
      status: res.status,
      body: res.body as {
        data?: unknown;
        code?: string;
        errors?: { field: string; code: string; message?: string; params?: unknown }[];
      },
      headers: res.headers,
    }));
  };
  const cancel = (
    receiptId: string,
    fields: object = { reason: 'Cheque bounced' },
    token = owner.token,
  ) => api('post', `/v1/fee-receipts/${receiptId}/cancel`, token, fields);
  const receipt = (receiptId: string, token = owner.token) =>
    api('get', `/v1/fee-receipts/${receiptId}`, token);
  const closeYear = () =>
    run(sql`update academic_years set is_current = false, status = 0 where id = ${year}`);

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
      categories: [
        { categoryName: 'Tuition', amount: '30000.00', discountAmount: '2000.00', displayOrder: 0 },
        { categoryName: 'Transport', amount: '12000.00', displayOrder: 1 },
      ],
      instalments: [
        { instalmentNo: 1, dueDate: '2026-05-10' },
        { instalmentNo: 2, dueDate: '2026-06-02' },
        { instalmentNo: 3, dueDate: '2026-06-20' },
        { instalmentNo: 4, dueDate: '2026-12-15' },
      ],
    });
    succeeded(res, 201, 'fee structure');
    code = (await run(sql<{ code: string }>`select code from institutions where id = ${first}`))
      .rows[0]!.code;
    parentToken = (await signInMobile(t, parentEmail)).accessToken;
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('FEE-12 record a payment', () => {
    it('numbers the receipt, fills the oldest instalment first, freezes what it shows and audits', async () => {
      const id = await accountId(diya);
      const res = await pay(id, { note: 'Term 1', referenceNo: undefined });
      expect([res.status, res.body.code]).toEqual([201, 'PAYMENT_RECORDED']);
      const data = outcome(res);
      expect(data.receipt).toMatchObject({
        feeAccountId: id,
        receiptNo: `${code}/2026-27/000001`,
        amount: '12000.00',
        paidDate: '2026-05-20',
        paymentMode: 1,
        referenceNo: null,
        note: 'Term 1',
        proofFileId: null,
        receiptStatus: 1,
        cancelledAt: null,
        cancelReason: null,
        isPdfReady: false,
      });
      expect(data.account).toMatchObject({
        version: 2,
        summary: {
          totalPayableAmount: '40000.00',
          paidAmount: '12000.00',
          balanceAmount: '28000.00',
        },
      });
      expect(paidOf(data)).toEqual(['10000.00', '2000.00', '0.00', '0.00']);
      expect(await stored(id)).toMatchObject({
        paid_amount: '12000.00',
        balance_amount: '28000.00',
      });

      const [row] = await receiptRows(id);
      expect(row).toMatchObject({ receipt_seq: 1, receipt_status: 1 });
      const names = (
        await run(
          sql<{
            institution: string;
            student: string;
            admission: string | null;
            class: string;
            section: string;
          }>`
            select i.name as institution, s.first_name || coalesce(' ' || s.last_name, '') as student,
                   s.admission_no as admission, c.display_name as class, x.display_name as section
              from students s, institutions i, classes c, sections x
             where s.id = ${diya.id} and i.id = ${first} and c.id = ${classId} and x.class_id = c.id`,
        )
      ).rows[0]!;
      expect(row!.receipt_snapshot).toEqual({
        institution: { name: names.institution, code },
        student: {
          name: names.student,
          admissionNo: names.admission,
          className: names.class,
          sectionName: names.section,
        },
        academicYear: '2026-27',
        receiptNo: `${code}/2026-27/000001`,
        amount: '12000.00',
        paidDate: '2026-05-20',
        paymentMode: 1,
        referenceNo: null,
        totalPayableAmount: '40000.00',
        paidAmount: '12000.00',
        balanceAmount: '28000.00',
      });
      expect(JSON.stringify(row!.receipt_snapshot)).not.toContain('Term 1');
      expect(await sequences()).toMatchObject([
        { period_key: '2026-27', prefix: `${code}/2026-27/`, next_value: 2 },
      ]);
      const entries = await audit(data.receipt.id);
      expect(entries.at(-1)).toMatchObject({ action: 'fee_receipt.recorded' });
      expect(entries.at(-1)!.new_values).toMatchObject({
        receipt_no: `${code}/2026-27/000001`,
        amount: '12000.00',
        paid_amount: '12000.00',
      });
    });

    it('shows the receipt on the Fees tab, with the note to an admin and without it to the parent', async () => {
      const id = await accountId(diya);
      const made = outcome(
        await pay(id, { note: 'Paid by uncle', paymentMode: 3, referenceNo: 'UPI-77' }),
      );
      const asAdmin = await api('get', `/v1/students/${diya.id}/fee-account`, owner.token);
      expect((asAdmin.body.data as unknown as { receipts: unknown[] }).receipts).toMatchObject([
        {
          id: made.receipt.id,
          receiptNo: `${code}/2026-27/000001`,
          note: 'Paid by uncle',
          receiptStatus: 1,
        },
      ]);
      const asParent = await api('get', `/v1/students/${diya.id}/fee-account`, parentToken);
      const seen = (asParent.body.data as unknown as { receipts: Record<string, unknown>[] })
        .receipts;
      expect(seen).toMatchObject([{ receiptNo: `${code}/2026-27/000001`, amount: '12000.00' }]);
      expect(seen[0]).not.toHaveProperty('note');
      expect(seen[0]).not.toHaveProperty('cancelReason');
    });

    it('takes the next number for the next payment, whoever pays, and lets the account be paid in full', async () => {
      const diyaId = await accountId(diya);
      const eshanId = await accountId(eshan);
      expect(outcome(await pay(diyaId)).receipt.receiptNo).toBe(`${code}/2026-27/000001`);
      expect(outcome(await pay(eshanId, { amount: '40000.00' })).receipt.receiptNo).toBe(
        `${code}/2026-27/000002`,
      );
      expect(await stored(eshanId)).toMatchObject({
        paid_amount: '40000.00',
        balance_amount: '0.00',
        payment_status: 3,
      });
      const last = await pay(diyaId, { amount: '28000.00' });
      expect(outcome(last).receipt.receiptNo).toBe(`${code}/2026-27/000003`);
      expect(paidOf(outcome(last))).toEqual(['10000.00', '10000.00', '10000.00', '10000.00']);
      const over = await pay(diyaId, { amount: '0.01' });
      expect(codeOf(over)).toEqual([422, 'AMOUNT_EXCEEDS_BALANCE']);
    });

    it('keeps the prefix of the year as it was on its first receipt', async () => {
      const id = await accountId(diya);
      await pay(id, { amount: '1000.00' });
      await run(sql`update institutions set code = ${`${code}Z`} where id = ${first}`);
      const second = outcome(await pay(id, { amount: '1000.00' }));
      expect(second.receipt.receiptNo).toBe(`${code}/2026-27/000002`);
    });

    it('counts each Institution on its own: the second Institution’s first receipt is 000001', async () => {
      const categoryId = (await kit.masters(admin, 'class-categories')).find(
        (c) => c.code === 'HIGH_SCHOOL',
      )!.id;
      const classes = await kit.masters(admin, 'predefined-classes');
      const sectionCodes = await kit.masters(admin, 'predefined-sections');
      const other = await kit.institution(owner.token, categoryId);
      const otherYear = await kit.year(owner.token, other, {
        startDate: '2026-04-01',
        endDate: '2027-03-31',
      });
      const otherClass = await kit.klass(
        owner.token,
        other,
        classes.find((c) => c.code === 'C09')!.id,
      );
      const place = {
        academicYearId: otherYear,
        classId: otherClass,
        sectionId: await kit.section(
          owner.token,
          otherClass,
          sectionCodes.find((c) => c.code === 'A')!.id,
        ),
      };
      const gita = await kit.student(owner.token, other, place, {
        firstName: 'Gita',
        enrolment: { ...place, rollNumber: '1' },
      });
      succeeded(
        await api('post', '/v1/fee-structures', owner.token, {
          institutionId: other,
          academicYearId: otherYear,
          classId: otherClass,
          applyTo: 1,
          categories: [{ categoryName: 'Tuition', amount: '5000.00', displayOrder: 0 }],
          instalments: [{ instalmentNo: 1, dueDate: '2026-05-10' }],
        }),
        201,
        'fee structure',
      );
      const otherAccount = (
        await database.transaction(
          { societyId, institutionIds: [other], roleCode: 2, personId: owner.person },
          (tx) =>
            sql<{ id: string }>`select a.id from student_fee_accounts a
              join student_enrolments e on e.id = a.student_enrolment_id
             where e.student_id = ${gita.id}`.execute(tx),
        )
      ).rows[0]!.id;
      const otherCode = (
        await run(sql<{ code: string }>`select code from institutions where id = ${other}`)
      ).rows[0]!.code;
      const id = await accountId(diya);
      expect(outcome(await pay(id, { amount: '1000.00' })).receipt.receiptNo).toBe(
        `${code}/2026-27/000001`,
      );
      expect(outcome(await pay(id, { amount: '1000.00' })).receipt.receiptNo).toBe(
        `${code}/2026-27/000002`,
      );
      expect(outcome(await pay(otherAccount, { amount: '1000.00' })).receipt.receiptNo).toBe(
        `${otherCode}/2026-27/000001`,
      );
    });

    it('keeps numbering a year under the label of its first receipt when AY-03 changes the dates', async () => {
      const id = await accountId(diya);
      expect(outcome(await pay(id, { amount: '1000.00' })).receipt.receiptNo).toBe(
        `${code}/2026-27/000001`,
      );
      // Ending the year in the same calendar year would give it the label `2026`, and a new counter that starts at 1.
      const edited = await api('patch', `/v1/academic-years/${year}`, owner.token, {
        version: 1,
        endDate: '2026-12-31',
      });
      succeeded(edited, 200, 'academic year');
      const next = await pay(id, { amount: '1000.00' });
      expect(next.status).toBe(201);
      expect(outcome(next).receipt.receiptNo).toBe(`${code}/2026-27/000002`);
      expect(
        (await receiptRows(id)).map((row) => row.receipt_snapshot.academicYear as string),
      ).toEqual(['2026-27', '2026-27']);
      expect(await sequences()).toMatchObject([{ period_key: '2026-27', next_value: 3 }]);
    });

    it('reads the label from the number of a receipt that was not written by FEE-12 (a seed, a data fix)', async () => {
      const id = await accountId(diya);
      await run(
        sql`insert into fee_receipts
              (society_id, institution_id, academic_year_id, fee_account_id, receipt_no, receipt_seq, amount,
               paid_date, payment_mode, receipt_snapshot)
            values (${societyId}, ${first}, ${year}, ${id}, ${`${code}/2026-27/000001`}, 1, '1000.00',
               '2026-05-20', 1, ${JSON.stringify({ seeded: true })}::jsonb)`,
      );
      await run(
        sql`insert into number_sequences (sequence_type, society_id, institution_id, period_key, prefix, next_value)
            values (1, ${societyId}, ${first}, '2026-27', ${`${code}/2026-27/`}, 2)`,
      );
      await run(sql`update student_fee_accounts set paid_amount = '1000.00' where id = ${id}`);
      succeeded(
        await api('patch', `/v1/academic-years/${year}`, owner.token, {
          version: 1,
          endDate: '2026-12-31',
        }),
        200,
        'academic year',
      );
      const next = await pay(id, { amount: '1000.00' });
      expect(next.status).toBe(201);
      expect(outcome(next).receipt.receiptNo).toBe(`${code}/2026-27/000002`);
    });

    it('numbers a year that has no receipt yet from its current dates', async () => {
      succeeded(
        await api('patch', `/v1/academic-years/${year}`, owner.token, {
          version: 1,
          endDate: '2026-12-31',
        }),
        200,
        'academic year',
      );
      expect(outcome(await pay(await accountId(diya))).receipt.receiptNo).toBe(
        `${code}/2026/000001`,
      );
    });

    it('gives a 50-character Institution code its whole number', async () => {
      const long = `L${randomUUID().replaceAll('-', '')}`.padEnd(50, 'X');
      expect(long).toHaveLength(50);
      await run(sql`update institutions set code = ${long} where id = ${first}`);
      const res = await pay(await accountId(diya));
      expect(outcome(res).receipt.receiptNo).toBe(`${long}/2026-27/000001`);
      expect(outcome(res).receipt.receiptNo).toHaveLength(50 + '/2026-27/000001'.length);
    });

    describe('numbers have no gaps', () => {
      it('gives six payments at once six different numbers, one to six, and every payment its own amount', async () => {
        const diyaId = await accountId(diya);
        const eshanId = await accountId(eshan);
        const results = await Promise.all(
          [diyaId, eshanId, diyaId, eshanId, diyaId, eshanId].map((id) =>
            pay(id, { amount: '1000.00' }),
          ),
        );
        expect(results.map((res) => res.status)).toEqual([201, 201, 201, 201, 201, 201]);
        const numbers = results.map((res) => outcome(res).receipt.receiptNo).toSorted();
        expect(numbers).toEqual([1, 2, 3, 4, 5, 6].map((n) => `${code}/2026-27/00000${String(n)}`));
        expect(await stored(diyaId)).toMatchObject({ paid_amount: '3000.00', version: 4 });
        expect(await stored(eshanId)).toMatchObject({ paid_amount: '3000.00', version: 4 });
        expect(await sequences()).toMatchObject([{ next_value: 7 }]);
      });

      it('hands a number back when the payment that took it is rolled back', async () => {
        const id = await accountId(diya);
        await pay(id, { amount: '1000.00' });
        const numbers = t.app.get(NumberSequenceService);
        await expect(
          database.transaction(asOwner(), async (tx) => {
            await numbers.nextFeeReceipt(tx, {
              societyId,
              institutionId: first,
              institutionCode: code,
              yearLabel: '2026-27',
            });
            throw new Error('the payment failed after taking its number');
          }),
        ).rejects.toThrow('after taking its number');
        const next = outcome(await pay(id, { amount: '1000.00' }));
        expect(next.receipt.receiptNo).toBe(`${code}/2026-27/000002`);
        expect((await receiptRows(id)).map((row) => row.receipt_seq)).toEqual([1, 2]);
      });

      it('does not use a number for a payment that is refused', async () => {
        const id = await accountId(diya);
        for (const bad of [
          { amount: '0.00' },
          { amount: '99999.00' },
          { paidDate: '2026-06-02' },
          { paymentMode: 3 },
        ]) {
          expect((await pay(id, bad)).status).toBeGreaterThanOrEqual(400);
        }
        expect(await sequences()).toEqual([]);
        expect(outcome(await pay(id)).receipt.receiptNo).toBe(`${code}/2026-27/000001`);
      });

      it('never gives a cancelled receipt’s number again', async () => {
        const id = await accountId(diya);
        const one = outcome(await pay(id, { amount: '1000.00' }));
        outcome(await pay(id, { amount: '1000.00' }));
        expect((await cancel(one.receipt.id)).status).toBe(200);
        const third = outcome(await pay(id, { amount: '1000.00' }));
        expect(third.receipt.receiptNo).toBe(`${code}/2026-27/000003`);
        expect((await receiptRows(id)).map((row) => [row.receipt_seq, row.receipt_status])).toEqual(
          [
            [1, 0],
            [2, 1],
            [3, 1],
          ],
        );
      });
    });

    describe('Idempotency-Key', () => {
      it('is required, and nothing is paid without it', async () => {
        const id = await accountId(diya);
        const res = await pay(id, {}, { key: null });
        expect(codeOf(res)).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
        expect(await receiptRows(id)).toEqual([]);
      });

      it('gives the first answer again to a retry, and makes the receipt once', async () => {
        const id = await accountId(diya);
        const key = randomUUID();
        const one = await pay(id, {}, { key });
        const again = await pay(id, {}, { key });
        expect([one.status, again.status]).toEqual([201, 201]);
        expect(again.headers['idempotent-replayed']).toBe('true');
        expect(one.headers['idempotent-replayed']).toBeUndefined();
        expect(outcome(again)).toEqual(outcome(one));
        expect(await receiptRows(id)).toHaveLength(1);
        expect(await stored(id)).toMatchObject({ paid_amount: '12000.00' });
      });

      it('refuses the same key for another payment (422 IDEMPOTENCY_KEY_REUSED), and for another account', async () => {
        const id = await accountId(diya);
        const key = randomUUID();
        await pay(id, {}, { key });
        expect(codeOf(await pay(id, { amount: '500.00' }, { key }))).toEqual([
          422,
          'IDEMPOTENCY_KEY_REUSED',
        ]);
        expect(codeOf(await pay(await accountId(eshan), {}, { key }))).toEqual([
          422,
          'IDEMPOTENCY_KEY_REUSED',
        ]);
        expect(await receiptRows(id)).toHaveLength(1);
      });

      it('answers a retry of a refused payment with the same refusal', async () => {
        const id = await accountId(diya);
        const key = randomUUID();
        const one = await pay(id, { amount: '99999.00' }, { key });
        const again = await pay(id, { amount: '99999.00' }, { key });
        expect([one.status, one.body.code]).toEqual([422, 'AMOUNT_EXCEEDS_BALANCE']);
        expect([again.status, again.body.code]).toEqual([422, 'AMOUNT_EXCEEDS_BALANCE']);
      });
    });

    describe('what it refuses', () => {
      it.each([
        [{ amount: '0.00' }, 400, 'VALIDATION_FAILED', { amount: 'OUT_OF_RANGE' }],
        [{ amount: '12' }, 400, 'VALIDATION_FAILED', { amount: 'INVALID_FORMAT' }],
        [{ amount: 12 }, 400, 'VALIDATION_FAILED', { amount: 'INVALID_TYPE' }],
        [{ paidDate: '2026-02-30' }, 400, 'VALIDATION_FAILED', { paidDate: 'INVALID_FORMAT' }],
        [{ paymentMode: 5 }, 400, 'VALIDATION_FAILED', { paymentMode: 'INVALID_CODE' }],
        [{ paymentMode: 2 }, 400, 'VALIDATION_FAILED', { referenceNo: 'REQUIRED' }],
        [
          { paymentMode: 4, referenceNo: ' ' },
          400,
          'VALIDATION_FAILED',
          { referenceNo: 'TOO_SHORT' },
        ],
        [{ note: 'x'.repeat(501) }, 400, 'VALIDATION_FAILED', { note: 'TOO_LONG' }],
        [
          { proofFileId: 'not-a-uuid' },
          400,
          'VALIDATION_FAILED',
          { proofFileId: 'INVALID_FORMAT' },
        ],
      ])('%j: %i %s', async (fields, status, refusal, problems) => {
        const id = await accountId(diya);
        const res = await pay(id, fields);
        expect([res.status, res.body.code]).toEqual([status, refusal]);
        expect(fieldsOf(res)).toMatchObject(problems);
        expect(await receiptRows(id)).toEqual([]);
      });

      it('takes a reference for any mode, and none for cash', async () => {
        const id = await accountId(diya);
        for (const [paymentMode, referenceNo] of [
          [1, 'CASH-1'],
          [2, 'NEFT-9'],
          [3, 'UPI-4'],
          [4, '000123'],
        ] as const) {
          const res = await pay(id, { amount: '100.00', paymentMode, referenceNo });
          expect(outcome(res).receipt).toMatchObject({ paymentMode, referenceNo });
        }
      });

      it('refuses a date that has not come (422 DATE_IN_FUTURE) and one before the year began (422 DATE_OUTSIDE_CURRENT_YEAR)', async () => {
        const id = await accountId(diya);
        expect(codeOf(await pay(id, { paidDate: '2026-06-02' }))).toEqual([422, 'DATE_IN_FUTURE']);
        expect(codeOf(await pay(id, { paidDate: '2026-03-31' }))).toEqual([
          422,
          'DATE_OUTSIDE_CURRENT_YEAR',
        ]);
        expect((await pay(id, { paidDate: '2026-04-01', amount: '1.00' })).status).toBe(201);
        expect((await pay(id, { paidDate: '2026-06-01', amount: '1.00' })).status).toBe(201);
      });

      it('takes at most the balance (422 AMOUNT_EXCEEDS_BALANCE, with the most) and writes nothing when it refuses', async () => {
        const id = await accountId(diya);
        await pay(id, { amount: '39000.00' });
        const res = await pay(id, { amount: '1000.01' });
        expect(codeOf(res)).toEqual([422, 'AMOUNT_EXCEEDS_BALANCE']);
        expect(res.body.errors).toMatchObject([
          { field: 'amount', code: 'AMOUNT_EXCEEDS_BALANCE', params: { max: '1000.00' } },
        ]);
        const inKannada = await pay(id, { amount: '1000.01' }, { language: 'kn' });
        expect(inKannada.body.errors).toMatchObject([
          { field: 'amount', message: 'ಗರಿಷ್ಠ 1000.00' },
        ]);
        expect((await receiptRows(id)).map((row) => row.receipt_seq)).toEqual([1]);
        expect((await pay(id, { amount: '1000.00' })).status).toBe(201);
      });

      it('refuses a closed account (422 ACCOUNT_CLOSED)', async () => {
        const id = await accountId(diya);
        await run(sql`update student_fee_accounts set account_status = 0 where id = ${id}`);
        expect(codeOf(await pay(id))).toEqual([422, 'ACCOUNT_CLOSED']);
        expect(await receiptRows(id)).toEqual([]);
      });

      it('still takes a payment for a year that has been closed', async () => {
        const id = await accountId(diya);
        await closeYear();
        const res = await pay(id);
        expect(codeOf(res)).toEqual([201, 'PAYMENT_RECORDED']);
      });

      it('is 404 for an account that is not the caller’s, and 403 for a teacher and a parent', async () => {
        const id = await accountId(diya);
        expect((await pay(id, {}, { token: otherOwner.token })).status).toBe(404);
        expect((await pay(id, {}, { token: secondAdmin.token })).status).toBe(404);
        expect((await pay(randomUUID())).status).toBe(404);
        expect((await pay(id, {}, { token: teacherToken })).status).toBe(403);
        expect((await pay(id, {}, { token: parentToken })).status).toBe(403);
        expect((await pay(id, { amount: '100.00' }, { token: firstAdmin.token })).status).toBe(201);
        expect(await receiptRows(id)).toHaveLength(1);
      });
    });

    describe('the proof of payment', () => {
      it('is kept with the receipt when it is a Ready payment proof of the Institution', async () => {
        const id = await accountId(diya);
        const proof = await kit.readyFile(owner.token, first, { purpose: 7 }, true);
        const res = await pay(id, { proofFileId: proof });
        expect(outcome(res).receipt.proofFileId).toBe(proof);
        expect((await receiptRows(id))[0]!.proof_file_id).toBe(proof);
      });

      it('is refused for a file of another purpose (400 INVALID_VALUE), and for one that is not there (404)', async () => {
        const id = await accountId(diya);
        const document = await kit.readyFile(owner.token, first);
        const wrong = await pay(id, { proofFileId: document });
        expect([wrong.status, fieldsOf(wrong)]).toEqual([400, { proofFileId: 'INVALID_VALUE' }]);
        expect((await pay(id, { proofFileId: randomUUID() })).status).toBe(404);
        expect(await receiptRows(id)).toEqual([]);
        expect(await sequences()).toEqual([]);
      });
    });
  });

  describe('FEE-13 one receipt', () => {
    it('answers the receipt to an Owner and an Admin of the Institution, and 404 to anyone else', async () => {
      const made = outcome(await pay(await accountId(diya), { note: 'Term 1' }));
      for (const token of [owner.token, firstAdmin.token]) {
        const res = await receipt(made.receipt.id, token);
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual(made.receipt);
      }
      expect((await receipt(made.receipt.id, otherOwner.token)).status).toBe(404);
      expect((await receipt(made.receipt.id, secondAdmin.token)).status).toBe(404);
      expect((await receipt(randomUUID())).status).toBe(404);
      expect((await receipt(made.receipt.id, teacherToken)).status).toBe(403);
    });
  });

  describe('FEE-14 cancel a receipt', () => {
    it('keeps the receipt, takes its amount off what was paid, fills the instalments again and audits', async () => {
      const id = await accountId(diya);
      const one = outcome(await pay(id, { amount: '12000.00' }));
      const two = outcome(await pay(id, { amount: '3000.00' }));
      expect(paidOf(two)).toEqual(['10000.00', '5000.00', '0.00', '0.00']);
      const res = await cancel(one.receipt.id, { reason: '  Cheque bounced  ' });
      expect(res.status).toBe(200);
      const data = outcome(res);
      expect(data.receipt).toMatchObject({
        id: one.receipt.id,
        receiptNo: one.receipt.receiptNo,
        receiptStatus: 0,
        cancelReason: 'Cheque bounced',
      });
      expect(data.receipt.cancelledAt).not.toBeNull();
      expect(data.account.summary).toMatchObject({
        paidAmount: '3000.00',
        balanceAmount: '37000.00',
      });
      expect(paidOf(data)).toEqual(['3000.00', '0.00', '0.00', '0.00']);
      expect(data.account.version).toBe(4);
      expect((await receiptRows(id)).map((row) => [row.receipt_seq, row.receipt_status])).toEqual([
        [1, 0],
        [2, 1],
      ]);
      const entries = await audit(one.receipt.id);
      expect(entries.at(-1)).toMatchObject({ action: 'fee_receipt.cancelled' });
      expect(entries.at(-1)!.new_values).toMatchObject({
        receipt_status: 0,
        cancel_reason: 'Cheque bounced',
        paid_amount: '3000.00',
      });
      const again = await receipt(one.receipt.id);
      expect(again.body.data).toMatchObject({ receiptStatus: 0, cancelReason: 'Cheque bounced' });
    });

    it('lets the balance be paid again after a cancel, and shows the cancelled receipt on the Fees tab', async () => {
      const id = await accountId(diya);
      const all = outcome(await pay(id, { amount: '40000.00' }));
      await cancel(all.receipt.id);
      expect(await stored(id)).toMatchObject({ paid_amount: '0.00', payment_status: 1 });
      expect((await pay(id, { amount: '40000.00' })).status).toBe(201);
      const tab = await api('get', `/v1/students/${diya.id}/fee-account`, owner.token);
      expect(
        (
          tab.body.data as unknown as {
            receipts: { receiptNo: string; receiptStatus: number; cancelReason: string | null }[];
          }
        ).receipts.map((r) => [r.receiptNo, r.receiptStatus, r.cancelReason]),
      ).toEqual([
        [`${code}/2026-27/000002`, 1, null],
        [`${code}/2026-27/000001`, 0, 'Cheque bounced'],
      ]);
    });

    it('is 409 ALREADY_CANCELLED the second time, and when two cancels come at once only one counts', async () => {
      const id = await accountId(diya);
      const made = outcome(await pay(id, { amount: '5000.00' }));
      const [a, b] = await Promise.all([cancel(made.receipt.id), cancel(made.receipt.id)]);
      expect([a.status, b.status].toSorted()).toEqual([200, 409]);
      const refused = a.status === 409 ? a : b;
      expect(refused.body.code).toBe('ALREADY_CANCELLED');
      expect(await stored(id)).toMatchObject({ paid_amount: '0.00' });
      expect(codeOf(await cancel(made.receipt.id))).toEqual([409, 'ALREADY_CANCELLED']);
    });

    it('needs a reason of 5 to 500 characters that is not blank', async () => {
      const made = outcome(await pay(await accountId(diya)));
      for (const [fields, expected] of [
        [{}, { reason: 'REQUIRED' }],
        [{ reason: 'abcd' }, { reason: 'TOO_SHORT' }],
        [{ reason: 'x'.repeat(501) }, { reason: 'TOO_LONG' }],
        [{ reason: '       ' }, { reason: 'REQUIRED' }],
        [{ reason: 42 }, { reason: 'INVALID_TYPE' }],
      ] as const) {
        const res = await cancel(made.receipt.id, fields);
        expect([res.status, fieldsOf(res)]).toMatchObject([400, expected]);
      }
      expect((await receipt(made.receipt.id)).body.data).toMatchObject({ receiptStatus: 1 });
    });

    it('works for a closed account and a closed year, which is how an admin puts a mistake right', async () => {
      const id = await accountId(diya);
      const made = outcome(await pay(id, { amount: '2000.00' }));
      await closeYear();
      await run(sql`update student_fee_accounts set account_status = 0 where id = ${id}`);
      expect((await cancel(made.receipt.id)).status).toBe(200);
      expect(await stored(id)).toMatchObject({ paid_amount: '0.00' });
    });

    it('is 404 for a receipt that is not the caller’s, and 403 for a teacher and a parent', async () => {
      const made = outcome(await pay(await accountId(diya)));
      expect((await cancel(made.receipt.id, undefined, otherOwner.token)).status).toBe(404);
      expect((await cancel(made.receipt.id, undefined, secondAdmin.token)).status).toBe(404);
      expect((await cancel(randomUUID())).status).toBe(404);
      expect((await cancel(made.receipt.id, undefined, teacherToken)).status).toBe(403);
      expect((await cancel(made.receipt.id, undefined, parentToken)).status).toBe(403);
      expect((await receipt(made.receipt.id)).body.data).toMatchObject({ receiptStatus: 1 });
    });
  });

  describe('with the other edits of an account', () => {
    it('keeps what was paid when the instalments are set, and refuses a concession below it (422 WOULD_OVERPAY)', async () => {
      const id = await accountId(diya);
      await pay(id, { amount: '12000.00' });
      const version = (await stored(id)).version;
      const low = await api('put', `/v1/fee-accounts/${id}/concession`, owner.token, {
        version,
        additionalConcessionAmount: '30000.00',
      });
      expect(codeOf(low)).toEqual([422, 'WOULD_OVERPAY']);
      const set = await api('put', `/v1/fee-accounts/${id}/instalments`, owner.token, {
        version,
        instalments: [
          { instalmentNo: 1, amountDue: '4000.00' },
          { instalmentNo: 2, amountDue: '12000.00' },
          { instalmentNo: 3, amountDue: '12000.00' },
          { instalmentNo: 4, amountDue: '12000.00' },
        ],
      });
      expect(set.status).toBe(200);
      expect(
        (set.body.data as unknown as { instalments: { amountPaid: string }[] }).instalments.map(
          (e) => e.amountPaid,
        ),
      ).toEqual(['4000.00', '8000.00', '0.00', '0.00']);
    });
  });
});
