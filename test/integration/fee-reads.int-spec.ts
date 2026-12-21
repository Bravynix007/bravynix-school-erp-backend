import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql, type RawBuilder } from 'kysely';
import { toCents } from '../../src/common/money/money.js';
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
const missing = '0192f3b0-0000-7000-8000-00000000ffff';

const categories = (...rows: [string, string, string?][]) =>
  rows.map(([categoryName, amount, discountAmount], displayOrder) => ({
    categoryName,
    amount,
    ...(discountAmount === undefined ? {} : { discountAmount }),
    displayOrder,
  }));

const cents = (amount: string) => Number(toCents(amount));
const parentEmail = `${Math.random().toString(36).slice(2)}@parent.test`;
const guardian = {
  firstName: 'Ravi',
  relation: 1,
  phone: { countryCode: '91', number: '9845012345' },
  email: parentEmail,
  isPrimary: true,
  isEmergencyContact: true,
};

interface Summary {
  summary: {
    studentCount: number;
    totalFeesAmount: string;
    paidAmount: string;
    pendingAmount: string;
    owingStudentCount: number;
  };
  students: {
    studentId: string;
    firstName: string;
    photoFileId: string | null;
    rollNumber: string;
    sectionName: string | null;
    account: {
      totalPayableAmount: string;
      paidAmount: string;
      balanceAmount: string;
      paymentStatus: number;
    } | null;
  }[];
}

/** FEE-06 and FEE-07 (API design 9.9, 10.19): what a class owes, and a student's Fees tab. */
describe('fee reads', () => {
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
  let teacherId: string;
  let parentToken: string;
  let diyaPhoto: string;
  let societyId: string;
  let first: string;
  let second: string;
  let year: string;
  let classId: string;
  let otherClass: string;
  let nineA: StudentPlace;
  let nineB: StudentPlace;
  let diya: SchoolStudent;
  let eshan: SchoolStudent;
  let farah: SchoolStudent;

  const asOwner = () => ({
    societyId,
    institutionIds: [first],
    roleCode: 2,
    personId: owner.person,
  });
  const run = <Row>(query: RawBuilder<Row>) =>
    database.transaction(asOwner(), (tx) => query.execute(tx));
  const structure = async (fields: object = {}) => {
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
      ...fields,
    });
    return succeeded(res, 201, 'fee structure').body.data as unknown as { id: string };
  };
  const accountId = async (student: SchoolStudent) =>
    (
      await run(
        sql<{ id: string }>`select a.id from student_fee_accounts a
          join student_enrolments e on e.id = a.student_enrolment_id
         where e.student_id = ${student.id}`,
      )
    ).rows[0]!.id;
  /** Takes a payment on the account as the payment endpoint will (B5): a receipt, the total and the instalments. */
  const pay = async (
    student: SchoolStudent,
    amount: string,
    fields: { note?: string; cancelled?: string; paidDate?: string; reference?: string } = {},
  ) => {
    const id = await accountId(student);
    const receipt = (
      await run(
        sql<{ id: string }>`insert into fee_receipts
            (society_id, institution_id, academic_year_id, fee_account_id, receipt_no, receipt_seq, amount,
             paid_date, payment_mode, reference_no, receipt_snapshot, note, created_by, updated_by)
          values (${societyId}, ${first}, ${year}, ${id}, ${`T/${randomUUID().slice(0, 8)}`},
                  ${Math.floor(Math.random() * 1_000_000)}, ${amount}, ${fields.paidDate ?? '2026-05-20'}, 1,
                  ${fields.reference ?? null}, '{}'::jsonb, ${fields.note ?? null}, ${owner.person}, ${owner.person})
          returning id`,
      )
    ).rows[0]!;
    if (fields.cancelled === undefined) {
      await run(
        sql`update student_fee_accounts set paid_amount = paid_amount + ${amount}::numeric where id = ${id}`,
      );
      // The payment endpoint fills the oldest instalment first.
      const due = await run(
        sql<{ instalment_no: number; amount_due: string; amount_paid: string }>`
          select instalment_no, amount_due, amount_paid from student_fee_instalments
           where fee_account_id = ${id} order by instalment_no`,
      );
      let left = cents(amount);
      for (const row of due.rows) {
        const room = cents(row.amount_due) - cents(row.amount_paid);
        const fill = Math.min(left, room);
        if (fill <= 0) continue;
        left -= fill;
        await run(
          sql`update student_fee_instalments set amount_paid = amount_paid + ${(fill / 100).toFixed(2)}::numeric
               where fee_account_id = ${id} and instalment_no = ${row.instalment_no}`,
        );
      }
    } else {
      await run(
        sql`update fee_receipts set receipt_status = 0, cancelled_at = now(), cancelled_by = ${owner.person},
                   cancel_reason = ${fields.cancelled} where id = ${receipt.id}`,
      );
    }
  };
  const summary = (query: string, token = owner.token) =>
    api('get', `/v1/fees/summary?${query}`, token);

  const fieldsOf = async (query: string) =>
    Object.fromEntries(
      ((await summary(query)).body.errors ?? []).map((e: { field: string; code: string }) => [
        e.field,
        e.code,
      ]),
    );
  const forClass = (extra = '') => `institutionId=${first}&classId=${classId}${extra}`;
  const listedBy = async (query: string) => {
    const res = await summary(forClass(query));
    expect([res.status, res.body.code]).toEqual([200, 'OK']);
    const data = res.body.data as unknown as Summary;
    return { names: data.students.map((row) => row.firstName), data, meta: res.body.meta };
  };
  const tab = (student: SchoolStudent | string, query = '', token = owner.token) =>
    api(
      'get',
      `/v1/students/${typeof student === 'string' ? student : student.id}/fee-account${query}`,
      token,
    );
  const admit = (place: StudentPlace, fields: object = {}) =>
    kit.student(owner.token, first, place, fields);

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
    const sectionOf = (code: string) => sectionCodes.find((s) => s.code === code)!.id;
    societyId = await kit.society(admin);
    owner = await fixtures.owner(societyId);
    first = await kit.institution(owner.token, categoryId);
    second = await kit.institution(owner.token, categoryId);
    firstAdmin = await fixtures.institutionAdmin(societyId, [first]);
    secondAdmin = await fixtures.institutionAdmin(societyId, [second]);
    otherOwner = await fixtures.owner(await kit.society(admin));
    const teacher = await kit.staff(owner.token, first, categoryId);
    teacherId = teacher.id;
    teacherToken = await kit.actingAs(teacher.person.email, 4, societyId);
    // The year began before today (1 June 2026), so an instalment can be overdue.
    year = await kit.year(owner.token, first, { startDate: '2026-04-01', endDate: '2027-03-31' });
    classId = await kit.klass(owner.token, first, classes.find((c) => c.code === 'C09')!.id);
    otherClass = await kit.klass(owner.token, first, classes.find((c) => c.code === 'C10')!.id);
    const sectionA = await kit.section(owner.token, classId, sectionOf('A'));
    const sectionB = await kit.section(owner.token, classId, sectionOf('B'));
    nineA = { academicYearId: year, classId, sectionId: sectionA };
    nineB = { academicYearId: year, classId, sectionId: sectionB };
    diyaPhoto = await kit.readyFile(owner.token, first, { purpose: 3 }, true);
    diya = await admit(nineA, {
      firstName: 'Diya',
      photoFileId: diyaPhoto,
      guardians: [guardian],
      enrolment: { ...nineA, rollNumber: '1' },
    });
    eshan = await admit(nineA, { firstName: 'Eshan', enrolment: { ...nineA, rollNumber: '2' } });
    farah = await admit(nineB, { firstName: 'Farah', enrolment: { ...nineB, rollNumber: '1' } });
    parentToken = (await signInMobile(t, parentEmail)).accessToken;
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('FEE-06 the fees of a class', () => {
    it('adds up every student of the class for the tiles, and lists each with their own figures', async () => {
      await structure();
      await pay(diya, '9000.00');
      const res = await summary(forClass());
      expect([res.status, res.body.code]).toEqual([200, 'OK']);
      const data = res.body.data as unknown as Summary;
      expect(data.summary).toEqual({
        studentCount: 3,
        totalFeesAmount: '120000.00',
        paidAmount: '9000.00',
        pendingAmount: '111000.00',
        owingStudentCount: 3,
      });
      expect(data.students.map((row) => row.firstName)).toEqual(['Diya', 'Eshan', 'Farah']);
      expect(data.students[0]).toMatchObject({
        firstName: 'Diya',
        rollNumber: '1',
        account: {
          totalPayableAmount: '40000.00',
          paidAmount: '9000.00',
          balanceAmount: '31000.00',
          paymentStatus: 2,
        },
      });
      expect(data.students[1]!.account).toMatchObject({ paidAmount: '0.00', paymentStatus: 1 });
      expect(data.students.map((row) => row.photoFileId)).toEqual([diyaPhoto, null, null]);
      expect(res.body.meta).toMatchObject({ page: 1, limit: 20, totalItems: 3, totalPages: 1 });
      expect(data.students.every((row) => row.sectionName !== null)).toBe(true);
    });

    it('adds the tiles up over the whole class, not the page, and pages the students', async () => {
      await structure();
      await pay(farah, '1000.00');
      const one = await summary(forClass('&limit=2&page=1'));
      const two = await summary(forClass('&limit=2&page=2'));
      for (const res of [one, two]) {
        expect((res.body.data as unknown as Summary).summary).toMatchObject({
          studentCount: 3,
          totalFeesAmount: '120000.00',
          paidAmount: '1000.00',
        });
      }
      expect((one.body.data as unknown as Summary).students).toHaveLength(2);
      expect((two.body.data as unknown as Summary).students.map((row) => row.firstName)).toEqual([
        'Farah',
      ]);
      expect(two.body.meta).toMatchObject({ page: 2, limit: 2, totalItems: 3, totalPages: 2 });
    });

    it('narrows to a section, searches by name, and sorts by roll number', async () => {
      await structure();
      const inA = await summary(forClass(`&sectionId=${nineA.sectionId}`));
      const data = inA.body.data as unknown as Summary;
      expect(data.summary).toMatchObject({ studentCount: 2, totalFeesAmount: '80000.00' });
      expect(data.students.map((row) => row.firstName)).toEqual(['Diya', 'Eshan']);
      const search = await summary(forClass('&q=far'));
      expect((search.body.data as unknown as Summary).students.map((row) => row.firstName)).toEqual(
        ['Farah'],
      );
      expect((search.body.data as unknown as Summary).summary.studentCount).toBe(3);
      const sorted = await summary(forClass('&sort=-name'));
      expect((sorted.body.data as unknown as Summary).students.map((row) => row.firstName)).toEqual(
        ['Farah', 'Eshan', 'Diya'],
      );
      const bad = await summary(forClass('&sort=balance'));
      expect([bad.status, bad.body.code]).toEqual([400, 'INVALID_SORT']);
    });

    it('counts the students who still owe, and stops counting a student once all is paid', async () => {
      await structure();
      await pay(diya, '40000.00');
      await pay(eshan, '1000.00');
      const data = (await summary(forClass())).body.data as unknown as Summary;
      expect(data.summary).toMatchObject({ studentCount: 3, owingStudentCount: 2 });
    });

    it('narrows the list to a payment status, with its page count, and leaves the tiles over the whole class', async () => {
      await structure();
      await pay(diya, '40000.00');
      await pay(eshan, '1000.00');
      const notPaid = await listedBy('&paymentStatus=1');
      expect(notPaid.names).toEqual(['Farah']);
      expect(notPaid.meta).toMatchObject({ totalItems: 1, totalPages: 1 });
      expect((await listedBy('&paymentStatus=2')).names).toEqual(['Eshan']);
      expect((await listedBy('&paymentStatus=3')).names).toEqual(['Diya']);
      expect(notPaid.data.summary).toMatchObject({
        studentCount: 3,
        paidAmount: '41000.00',
        owingStudentCount: 2,
      });
      // With a section, a search and paging, the status still holds.
      expect((await listedBy(`&paymentStatus=1&sectionId=${nineA.sectionId}`)).names).toEqual([]);
      expect((await listedBy('&paymentStatus=1&q=far')).names).toEqual(['Farah']);
      expect((await listedBy('&paymentStatus=1&q=diya')).names).toEqual([]);
      const paged = await listedBy('&paymentStatus=2&limit=1&page=2');
      expect(paged.names).toEqual([]);
      expect(paged.meta).toMatchObject({ totalItems: 1, totalPages: 1 });
    });

    it('lists no student of a status when none has it, and none without an account in any status', async () => {
      await structure({ applyTo: 2, sectionId: nineA.sectionId });
      for (const status of [1, 2, 3]) {
        const found = (await summary(forClass(`&paymentStatus=${status}`))).body
          .data as unknown as Summary;
        expect(found.students.map((row) => row.firstName)).toEqual(
          status === 1 ? ['Diya', 'Eshan'] : [],
        );
      }
    });

    it.each([
      ['0', 'INVALID_CODE'],
      ['4', 'INVALID_CODE'],
      ['', 'INVALID_CODE'],
      ['paid', 'INVALID_TYPE'],
    ])('refuses the payment status %j', async (value, code) => {
      await structure();
      const res = await summary(forClass(`&paymentStatus=${value}`));
      expect([res.status, res.body.code]).toEqual([400, 'VALIDATION_FAILED']);
      expect(res.body.errors).toContainEqual(
        expect.objectContaining({ field: 'paymentStatus', code }),
      );
    });

    it('lists a student no structure bills with no account, adding nothing to the tiles', async () => {
      await structure({ applyTo: 2, sectionId: nineA.sectionId });
      const res = await summary(forClass());
      const data = res.body.data as unknown as Summary;
      expect(data.summary).toMatchObject({ studentCount: 3, totalFeesAmount: '80000.00' });
      expect(data.students.find((row) => row.firstName === 'Farah')!.account).toBeNull();
      const none = await summary(`institutionId=${first}&classId=${otherClass}`);
      expect(none.body.data).toEqual({
        summary: {
          studentCount: 0,
          totalFeesAmount: '0.00',
          paidAmount: '0.00',
          pendingAmount: '0.00',
          owingStudentCount: 0,
        },
        students: [],
      });
    });

    it('leaves a closed account out of the tiles, and shows no figures for it', async () => {
      const added = await structure();
      succeeded(await api('delete', `/v1/fee-structures/${added.id}`, owner.token), 200, 'delete');
      const data = (await summary(forClass())).body.data as unknown as Summary;
      expect(data.summary).toEqual({
        studentCount: 3,
        totalFeesAmount: '0.00',
        paidAmount: '0.00',
        pendingAmount: '0.00',
        owingStudentCount: 0,
      });
      expect(data.students.every((row) => row.account === null)).toBe(true);
    });

    it('counts and lists the active students only, but keeps what a student who left still owes in the tiles', async () => {
      await structure();
      succeeded(
        await api('delete', `/v1/students/${eshan.id}?reason=1`, owner.token),
        200,
        'leave',
      );
      await pay(eshan, '9000.00');
      const res = await summary(forClass());
      const data = res.body.data as unknown as Summary;
      expect(data.summary.studentCount).toBe(2);
      expect(data.students.map((row) => row.firstName)).toEqual(['Diya', 'Farah']);
      expect(data.summary).toMatchObject({
        totalFeesAmount: '120000.00',
        paidAmount: '9000.00',
        pendingAmount: '111000.00',
        // Eshan left and still owes: counted, like what he owes.
        owingStudentCount: 3,
      });
      // An Owner or an Admin still opens the student's account to settle it.
      const left = await tab(eshan);
      expect(left.body.data).toMatchObject({
        summary: { totalPayableAmount: '40000.00', paidAmount: '9000.00' },
      });
    });

    it('does not count the account of an enrolment that was cancelled, nor a student moved to another class', async () => {
      await structure();
      succeeded(
        await api('delete', `/v1/students/${eshan.id}?reason=2`, owner.token),
        200,
        'mistake',
      );
      const data = (await summary(forClass())).body.data as unknown as Summary;
      expect(data.summary).toMatchObject({ studentCount: 2, totalFeesAmount: '80000.00' });
      const elsewhere = (await summary(`institutionId=${first}&classId=${otherClass}`)).body
        .data as unknown as Summary;
      expect(elsewhere.summary).toMatchObject({ studentCount: 0, totalFeesAmount: '0.00' });
    });

    it('reads the year named, and refuses what is not one of the Institution’s', async () => {
      await structure();
      const next = await kit.year(owner.token, first, {
        name: '2027-2028',
        startDate: '2027-04-01',
        endDate: '2028-03-31',
      });
      const named = await summary(forClass(`&academicYearId=${year}`));
      expect((named.body.data as unknown as Summary).summary.studentCount).toBe(3);
      const empty = await summary(forClass(`&academicYearId=${next}`));
      expect((empty.body.data as unknown as Summary).summary.studentCount).toBe(0);
      const foreign = await kit.year(owner.token, second);
      expect((await summary(forClass(`&academicYearId=${foreign}`))).status).toBe(404);
      expect((await summary(forClass(`&academicYearId=${missing}`))).status).toBe(404);
    });

    it('refuses a section of another class (422), and a class or section that is not there (404)', async () => {
      const otherSection = await kit.section(
        owner.token,
        otherClass,
        (await kit.masters(admin, 'predefined-sections')).find((c) => c.code === 'A')!.id,
      );
      const res = await summary(forClass(`&sectionId=${otherSection}`));
      expect([res.status, res.body.code]).toEqual([422, 'SECTION_NOT_IN_CLASS']);
      expect((await summary(forClass(`&sectionId=${missing}`))).status).toBe(404);
      expect((await summary(`institutionId=${first}&classId=${missing}`)).status).toBe(404);
    });

    it('lets an Admin of the Institution read, and refuses everyone else', async () => {
      await structure();
      expect((await summary(forClass(), firstAdmin.token)).status).toBe(200);
      expect((await summary(forClass(), teacherToken)).status).toBe(403);
      expect((await summary(forClass(), parentToken)).status).toBe(403);
      expect((await summary(forClass(), secondAdmin.token)).status).toBe(404);
      expect((await summary(forClass(), otherOwner.token)).status).toBe(404);
      expect((await summary(`institutionId=${missing}&classId=${classId}`)).status).toBe(404);
    });

    it('checks the query (400)', async () => {
      expect(await fieldsOf(`classId=${classId}`)).toEqual({ institutionId: 'REQUIRED' });
      expect(await fieldsOf(`institutionId=${first}`)).toEqual({ classId: 'REQUIRED' });
      expect(await fieldsOf(forClass('&limit=0'))).toHaveProperty('limit');
      expect(await fieldsOf(forClass('&sectionId=nope'))).toHaveProperty('sectionId');
    });
  });

  describe('FEE-07 a student’s Fees tab', () => {
    it('shows the summary, the breakdown, the instalments with their status today and the receipts', async () => {
      await structure();
      await pay(diya, '9000.00', { note: 'Paid at the desk', reference: 'UPI-8841' });
      const res = await tab(diya);
      expect([res.status, res.body.code]).toEqual([200, 'OK']);
      const data = res.body.data as unknown as {
        id: string;
        summary: Record<string, unknown>;
        breakdown: { lines: { categoryName: string; netAmount: string }[]; [key: string]: unknown };
        instalments: {
          instalmentNo: number;
          amountDue: string;
          amountPaid: string;
          status: string;
        }[];
        receipts: { amount: string; note?: string; isPdfReady: boolean; receiptStatus: number }[];
      };
      expect(data.id).toBe(await accountId(diya));
      // The years to choose among come in `meta`, since a parent cannot read AY-01.
      expect(res.body.meta).toEqual({ years: [{ id: year, name: '2026-2027', isCurrent: true }] });
      expect(data.summary).toEqual({
        totalPayableAmount: '40000.00',
        paidAmount: '9000.00',
        balanceAmount: '31000.00',
        paymentStatus: 2,
      });
      expect(data.breakdown).toMatchObject({
        baseAmount: '42000.00',
        categoryDiscountAmount: '2000.00',
        additionalConcessionAmount: '0.00',
        concessionNote: null,
      });
      expect(data.breakdown.lines.map((line) => [line.categoryName, line.netAmount])).toEqual([
        ['Tuition', '28000.00'],
        ['Transport', '12000.00'],
      ]);
      // 1 June 2026: the 10 May one is overdue even though it is paid in part, the 2 June one is due, the 20 June
      // one and the December one are still to come. 9000.00 fills the first instalment (10000.00) in part.
      expect(
        data.instalments.map((i) => [i.instalmentNo, i.amountDue, i.amountPaid, i.status]),
      ).toEqual([
        [1, '10000.00', '9000.00', 'overdue'],
        [2, '10000.00', '0.00', 'due'],
        [3, '10000.00', '0.00', 'upcoming'],
        [4, '10000.00', '0.00', 'upcoming'],
      ]);
      expect(data.receipts).toMatchObject([
        {
          amount: '9000.00',
          note: 'Paid at the desk',
          referenceNo: 'UPI-8841',
          isPdfReady: false,
          receiptStatus: 1,
        },
      ]);
    });

    it('lists a cancelled receipt in the history with its status', async () => {
      await structure();
      await pay(diya, '1000.00', { paidDate: '2026-05-21' });
      await pay(diya, '2000.00', { cancelled: 'Wrong student', paidDate: '2026-05-22' });
      const data = (await tab(diya)).body.data as unknown as {
        receipts: { amount: string; receiptStatus: number; cancelReason?: string }[];
      };
      expect(data.receipts.map((r) => [r.amount, r.receiptStatus])).toEqual([
        ['2000.00', 0],
        ['1000.00', 1],
      ]);
      expect(data.receipts[0]!.cancelReason).toBe('Wrong student');
    });

    it('offers the years the student has an account in, a closed one too, and the current one, newest first, with or without an account in the year asked for', async () => {
      await structure();
      // The year of the account is closed, and a new one is current: arrears are still read (and paid) on the old one.
      await run(sql`update academic_years set status = 0, is_current = false where id = ${year}`);
      const next = await kit.year(owner.token, first, {
        name: '2027-2028',
        startDate: '2027-04-01',
        endDate: '2028-03-31',
      });
      const expected = {
        years: [
          { id: next, name: '2027-2028', isCurrent: true },
          { id: year, name: '2026-2027', isCurrent: false },
        ],
      };
      for (const token of [owner.token, parentToken]) {
        const old = await tab(diya, `?academicYearId=${year}`, token);
        expect([old.status, old.body.code]).toEqual([200, 'OK']);
        expect(old.body.meta).toEqual(expected);
        // No account in the current year: no data, and still the list, so the parent can go back to the old one.
        const current = await tab(diya, '', token);
        expect([current.status, current.body.code, current.body.data]).toEqual([
          200,
          'NO_FEE_STRUCTURE',
          null,
        ]);
        expect(current.body.meta).toEqual(expected);
      }
    });

    it('does not offer a year whose only account is closed', async () => {
      await structure();
      // The account of the old year is closed (its structure was taken off), and a new year is current.
      await run(
        sql`update student_fee_accounts set account_status = 0 where id = ${await accountId(diya)}`,
      );
      const next = await kit.year(owner.token, first, {
        name: '2027-2028',
        startDate: '2027-04-01',
        endDate: '2028-03-31',
      });
      await run(sql`update academic_years set is_current = false where id = ${year}`);
      await run(sql`update academic_years set is_current = true where id = ${next}`);
      for (const token of [owner.token, parentToken]) {
        const res = await tab(diya, '', token);
        expect([res.status, res.body.code, res.body.data]).toEqual([200, 'NO_FEE_STRUCTURE', null]);
        expect(res.body.meta).toEqual({
          years: [{ id: next, name: '2027-2028', isCurrent: true }],
        });
      }
    });

    it('says NO_FEE_STRUCTURE for a student no structure bills, for a closed account, and for a year they have no account in', async () => {
      const none = await tab(diya);
      expect([none.status, none.body.code, none.body.data]).toEqual([
        200,
        'NO_FEE_STRUCTURE',
        null,
      ]);
      const added = await structure();
      expect((await tab(diya)).body.data).not.toBeNull();
      await api('delete', `/v1/fee-structures/${added.id}`, owner.token);
      const closed = await tab(diya);
      expect([closed.body.code, closed.body.data]).toEqual(['NO_FEE_STRUCTURE', null]);
      await structure();
      const next = await kit.year(owner.token, first, {
        name: '2027-2028',
        startDate: '2027-04-01',
        endDate: '2028-03-31',
      });
      const other = await tab(diya, `?academicYearId=${next}`);
      expect([other.status, other.body.code]).toEqual([200, 'NO_FEE_STRUCTURE']);
      expect((await tab(diya, `?academicYearId=${missing}`)).status).toBe(404);
      const foreign = await kit.year(owner.token, second);
      expect((await tab(diya, `?academicYearId=${foreign}`)).status).toBe(404);
    });

    it('shows a parent their own child’s fees without the concession note and the receipts’ notes', async () => {
      await structure();
      await pay(diya, '1000.00', { note: 'Internal remark', reference: 'CHQ-204' });
      await run(
        sql`update student_fee_accounts set additional_concession_amount = 500.00,
                   concession_note = 'Staff child', total_payable_amount = 39500.00
             where id = ${await accountId(diya)}`,
      );
      const admin1 = (await tab(diya)).body.data as unknown as {
        breakdown: Record<string, unknown>;
        receipts: Record<string, unknown>[];
      };
      expect(admin1.breakdown).toHaveProperty('concessionNote', 'Staff child');
      expect(admin1.receipts[0]).toHaveProperty('note', 'Internal remark');
      const res = await tab(diya, '', parentToken);
      expect(res.status).toBe(200);
      const parent = res.body.data as unknown as typeof admin1;
      expect(parent.breakdown).toMatchObject({ additionalConcessionAmount: '500.00' });
      expect(res.body.meta).toEqual({ years: [{ id: year, name: '2026-2027', isCurrent: true }] });
      expect(parent.breakdown).not.toHaveProperty('concessionNote');
      expect(parent.receipts[0]).not.toHaveProperty('note');
      expect(parent.receipts[0]).not.toHaveProperty('cancelReason');
      // The reference is on the receipt the parent holds (FEE-13 shows it to them as well).
      expect(parent.receipts[0]).toHaveProperty('referenceNo', 'CHQ-204');
      expect(JSON.stringify(res.body)).not.toContain('Staff child');
      expect(JSON.stringify(res.body)).not.toContain('Internal remark');
    });

    it('keeps a parent to their own child (404 for a classmate), and stops a blocked child (403 CHILD_ACCESS_BLOCKED)', async () => {
      await structure();
      expect((await tab(eshan, '', parentToken)).status).toBe(404);
      expect((await tab(farah, '', parentToken)).status).toBe(404);
      succeeded(await api('post', `/v1/students/${diya.id}/block`, owner.token, {}), 200, 'block');
      const blocked = await tab(diya, '', parentToken);
      expect([blocked.status, blocked.body.code]).toEqual([403, 'CHILD_ACCESS_BLOCKED']);
      expect((await tab(diya)).status).toBe(200);
    });

    it('refuses a teacher (403), another Institution’s Admin and another Society (404), and an ID that is not a student', async () => {
      await structure();
      expect((await tab(diya, '', teacherToken)).status).toBe(403);
      // The class teacher of the student’s own section is refused too: fees are not for teachers (PRD 8.3).
      succeeded(
        await api('put', `/v1/staff/${teacherId}/class-teacher`, owner.token, {
          academicYearId: year,
          sectionId: nineA.sectionId,
        }),
        200,
        'class teacher',
      );
      expect((await tab(diya, '', teacherToken)).status).toBe(403);
      expect((await summary(forClass(), teacherToken)).status).toBe(403);
      expect((await tab(diya, '', firstAdmin.token)).status).toBe(200);
      expect((await tab(diya, '', secondAdmin.token)).status).toBe(404);
      expect((await tab(diya, '', otherOwner.token)).status).toBe(404);
      expect((await tab(missing)).status).toBe(404);
      expect((await tab('not-an-id')).status).toBe(404);
    });
  });
});
