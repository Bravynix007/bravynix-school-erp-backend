import { sql, Kysely, PostgresDialect } from 'kysely';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { readAuditRows } from '../support/audit-rows.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit, succeeded } from '../support/school-kit.js';
import { signInMobile } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const missing = '0192f3b0-0000-7000-8000-00000000ffff';

interface Structure {
  id: string;
  institutionId: string;
  academicYearId: string;
  classId: string;
  sectionId: string | null;
  applyTo: number;
  totalAmount: string;
  instalmentCount: number;
  categories: { id: string; categoryName: string; amount: string; discountAmount: string }[];
  instalments: { instalmentNo: number; dueDate: string }[];
  affectedStudentCount?: number;
  status: number;
  version: number;
}

const fieldsOf = (res: { body: { errors?: { field: string; code: string }[] } }) =>
  Object.fromEntries((res.body.errors ?? []).map((e) => [e.field, e.code]));

const categories = (...rows: [string, string, string?][]) =>
  rows.map(([categoryName, amount, discountAmount], displayOrder) => ({
    categoryName,
    amount,
    ...(discountAmount === undefined ? {} : { discountAmount }),
    displayOrder,
  }));

/** The categories of a structure as an edit sends them back, with these changes by name. */
const sentBack = (
  structure: Structure,
  changes: Record<string, object | null> = {},
  extra: object[] = [],
) => [
  ...structure.categories.flatMap((category, displayOrder) => {
    const change = changes[category.categoryName];
    if (change === null) return [];
    return [
      {
        id: category.id,
        categoryName: category.categoryName,
        amount: category.amount,
        discountAmount: category.discountAmount,
        displayOrder,
        ...change,
      },
    ];
  }),
  ...extra,
];

const idOf = (structure: Structure, name: string) =>
  structure.categories.find((category) => category.categoryName === name)!.id;

const parentEmail = `${Math.random().toString(36).slice(2)}@parent.test`;
const guardian = {
  firstName: 'Ravi',
  relation: 1,
  phone: { countryCode: '91', number: '9845012345' },
  email: parentEmail,
  isPrimary: true,
  isEmergencyContact: true,
};

describe('FEE-01 to FEE-05 fee structures (API design 9.9, 10.17, 10.18)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let admin: string;

  let societyA: string;
  let first: string;
  let second: string;
  let owner: SignedInPerson;
  let firstAdmin: SignedInPerson;
  let secondAdmin: SignedInPerson;
  let otherOwner: SignedInPerson;
  let teacherToken: string;
  let parentToken: string;
  let year: string;
  let classId: string;
  let sectionA: string;
  let sectionB: string;
  /** Two students in section A (the first is the parent's child) and one in section B. */
  let diya: string;
  let eshan: string;
  let farah: string;
  let predefinedClass: string;
  let sectionCodeA: string;
  let categoryId: string;

  const body = (fields: object = {}) => ({
    institutionId: first,
    academicYearId: year,
    classId,
    applyTo: 1,
    categories: categories(['Tuition', '30000.00', '2000.00'], ['Transport', '12000.00']),
    instalments: [
      { instalmentNo: 1, dueDate: '2026-06-15' },
      { instalmentNo: 2, dueDate: '2026-09-15' },
      { instalmentNo: 3, dueDate: '2026-12-15' },
    ],
    ...fields,
  });
  const sectionBody = (sectionId: string, fields: object = {}) =>
    body({ applyTo: 2, sectionId, ...fields });
  const add = (fields: object = {}, token = owner.token) =>
    api('post', '/v1/fee-structures', token, body(fields));
  const addForSection = (sectionId: string, fields: object = {}, token = owner.token) =>
    api('post', '/v1/fee-structures', token, sectionBody(sectionId, fields));
  const added = async (res: Awaited<ReturnType<typeof add>>) =>
    succeeded(res, 201, 'fee structure').body.data as unknown as Structure;
  const applying = (query: string, token = owner.token) =>
    api('get', `/v1/fee-structures?${query}`, token);
  const edit = (id: string, fields: object, token = owner.token) =>
    api('patch', `/v1/fee-structures/${id}`, token, fields);
  const remove = (id: string, token = owner.token) =>
    api('delete', `/v1/fee-structures/${id}`, token);
  const stored = (id: string) =>
    database.transaction(asOwner(), (tx) =>
      tx.selectFrom('fee_structures').selectAll().where('id', '=', id).executeTakeFirstOrThrow(),
    );
  const asOwner = () => ({
    societyId: societyA,
    institutionIds: [first],
    roleCode: 2,
    personId: owner.person,
  });
  const audit = (entityId: string) =>
    readAuditRows<{
      action: string;
      institution_id: string | null;
      society_id: string | null;
      old_values: Record<string, unknown> | null;
      new_values: Record<string, unknown> | null;
    }>(ownerDb, sql`entity_id = ${entityId}`);

  /** The `fee_account.rebilled` entries of an account. */
  const rebilled = (accountId: string) =>
    readAuditRows<{
      action: string;
      institution_id: string | null;
      society_id: string | null;
      old_values: Record<string, unknown> | null;
      new_values: Record<string, unknown> | null;
    }>(ownerDb, sql`entity_id = ${accountId} and action = 'fee_account.rebilled'`);
  /** Every `fee_account.rebilled` entry of the Society. */
  const allRebilled = () =>
    readAuditRows<{ entity_id: string }>(
      ownerDb,
      sql`action = 'fee_account.rebilled' and society_id = ${societyA}`,
    );
  /** Writes rows by hand, to stand for what later slices will write (a concession, an admin's instalment). */
  const setRow = (query: ReturnType<typeof sql>) =>
    database.transaction(asOwner(), (tx) => query.execute(tx));

  /** What the database answers to a write: its constraint, its code, or `written`. */
  const refused = (
    work: (tx: Parameters<Parameters<DatabaseService['transaction']>[1]>[0]) => Promise<unknown>,
  ) =>
    database.transaction(asOwner(), work).then(
      () => 'written',
      (error: { constraint?: string; code?: string }) => error.constraint ?? error.code,
    );

  /** Closes the academic year, as an admin does once the next one is current. */
  const closeYear = () =>
    setRow(sql`update academic_years set is_current = false, status = 0 where id = ${year}`);

  /** The enrolment of a student. */
  const enrolmentOf = (studentId: string) =>
    database.transaction(asOwner(), async (tx) => {
      const row = await tx
        .selectFrom('student_enrolments')
        .select('id')
        .where('student_id', '=', studentId)
        .executeTakeFirstOrThrow();
      return row.id;
    });
  /** Every account of the Institution with its lines and instalments, by student. */
  const accounts = () =>
    database.transaction(asOwner(), async (tx) => {
      const rows = await tx
        .selectFrom('student_fee_accounts as a')
        .innerJoin('student_enrolments as e', 'e.id', 'a.student_enrolment_id')
        .selectAll('a')
        .select('e.student_id')
        .orderBy('a.id')
        .execute();
      return Promise.all(
        rows.map(async (row) => ({
          ...row,
          lines: await tx
            .selectFrom('student_fee_account_lines as l')
            .innerJoin('fee_structure_categories as c', 'c.id', 'l.fee_structure_category_id')
            .select([
              'c.category_name',
              'l.base_amount',
              'l.structure_discount_amount',
              'l.student_discount_amount',
              'l.net_amount',
            ])
            .where('l.fee_account_id', '=', row.id)
            .orderBy('c.category_name')
            .execute(),
          instalments: await tx
            .selectFrom('student_fee_instalments')
            .select([
              'instalment_no',
              'due_date',
              'amount_due',
              'amount_paid',
              'is_amount_overridden',
            ])
            .where('fee_account_id', '=', row.id)
            .orderBy('instalment_no')
            .execute(),
        })),
      );
    });
  const accountOf = async (studentId: string) =>
    (await accounts()).find((account) => account.student_id === studentId);
  /** Writes a payment as the payment endpoint does (Phase 7 B5): the account held, then a receipt and the total. */
  const writePayment = async (
    tx: Parameters<Parameters<DatabaseService['transaction']>[1]>[0],
    accountId: string,
    amount: string,
    no: string,
    seq: number,
  ) => {
    const account = await tx
      .selectFrom('student_fee_accounts')
      .select(['academic_year_id'])
      .where('id', '=', accountId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    await tx
      .insertInto('fee_receipts')
      .values({
        society_id: societyA,
        institution_id: first,
        academic_year_id: account.academic_year_id,
        fee_account_id: accountId,
        receipt_no: no,
        receipt_seq: seq,
        amount,
        paid_date: '2026-06-10',
        payment_mode: 1,
        receipt_snapshot: JSON.stringify({}),
        created_by: owner.person,
        updated_by: owner.person,
      })
      .execute();
    await tx
      .updateTable('student_fee_accounts')
      .set({ paid_amount: amount })
      .where('id', '=', accountId)
      .execute();
  };
  const pay = (accountId: string, amount: string, no = 'T/2026-27/000001', seq = 1) =>
    database.transaction(asOwner(), (tx) => writePayment(tx, accountId, amount, no, seq));
  /**
   * Holds a payment that has its receipt written and is not committed, sends `request`, waits until the request is
   * waiting on a lock, then commits the payment. What the request answers is what it makes of a payment that landed
   * while it ran.
   */
  const requestDuringPayment = async <Answer>(
    accountId: string,
    request: () => Promise<Answer>,
  ): Promise<Answer> => {
    let answer: Promise<Answer> | undefined;
    await database.transaction(asOwner(), async (tx) => {
      await writePayment(tx, accountId, '1000.00', 'T/2026-27/000001', 1);
      answer = request();
      for (let tries = 0; tries < 100; tries += 1) {
        const { rows } = await sql<{ waiting: number }>`
          select count(*)::int as waiting from pg_locks where not granted`.execute(ownerDb);
        if (rows[0]!.waiting > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    });
    if (!answer) throw new Error('the request was never sent');
    return answer;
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
    categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    predefinedClass = (await kit.masters(admin, 'predefined-classes')).find(
      (c) => c.code === 'C10',
    )!.id;
    const sections = await kit.masters(admin, 'predefined-sections');
    sectionCodeA = sections.find((c) => c.code === 'A')!.id;
    societyA = await kit.society(admin);
    owner = await fixtures.owner(societyA);
    first = await kit.institution(owner.token, categoryId);
    second = await kit.institution(owner.token, categoryId);
    year = await kit.year(owner.token, first);
    firstAdmin = await fixtures.institutionAdmin(societyA, [first]);
    secondAdmin = await fixtures.institutionAdmin(societyA, [second]);
    otherOwner = await fixtures.owner(await kit.society(admin));
    const teacher = await kit.staff(owner.token, first, categoryId);
    teacherToken = await kit.actingAs(teacher.person.email, 4, societyA);
    classId = await kit.klass(owner.token, first, predefinedClass);
    sectionA = await kit.section(owner.token, classId, sectionCodeA);
    sectionB = await kit.section(owner.token, classId, sections.find((c) => c.code === 'B')!.id);
    const place = (sectionId: string) => ({ academicYearId: year, classId, sectionId });
    diya = (await kit.student(owner.token, first, place(sectionA), { guardians: [guardian] })).id;
    eshan = (await kit.student(owner.token, first, place(sectionA), { firstName: 'Eshan' })).id;
    farah = (await kit.student(owner.token, first, place(sectionB), { firstName: 'Farah' })).id;
    parentToken = (await signInMobile(t, parentEmail)).accessToken;
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('FEE-02 add', () => {
    it('adds a class structure, answers it with its total and the students it bills, and opens their accounts', async () => {
      const res = await add();
      expect([res.status, res.body.code, (res.body as { message?: string }).message]).toEqual([
        201,
        'FEE_STRUCTURE_ADDED',
        'Fees structure added successfully',
      ]);
      const structure = res.body.data as unknown as Structure;
      expect(structure).toMatchObject({
        institutionId: first,
        academicYearId: year,
        classId,
        sectionId: null,
        applyTo: 1,
        totalAmount: '40000.00',
        instalmentCount: 3,
        affectedStudentCount: 3,
        status: 1,
        version: 1,
      });
      expect(structure.categories).toMatchObject([
        { categoryName: 'Tuition', amount: '30000.00', discountAmount: '2000.00' },
        { categoryName: 'Transport', amount: '12000.00', discountAmount: '0.00' },
      ]);
      expect(structure.instalments).toEqual([
        { instalmentNo: 1, dueDate: '2026-06-15' },
        { instalmentNo: 2, dueDate: '2026-09-15' },
        { instalmentNo: 3, dueDate: '2026-12-15' },
      ]);

      const rows = await accounts();
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        expect(row).toMatchObject({
          fee_structure_id: structure.id,
          academic_year_id: year,
          base_amount: '42000.00',
          category_discount_amount: '2000.00',
          additional_concession_amount: '0.00',
          total_payable_amount: '40000.00',
          paid_amount: '0.00',
          balance_amount: '40000.00',
          payment_status: 1,
          account_status: 1,
          version: 1,
        });
        expect(row.lines).toEqual([
          {
            category_name: 'Transport',
            base_amount: '12000.00',
            structure_discount_amount: '0.00',
            student_discount_amount: '0.00',
            net_amount: '12000.00',
          },
          {
            category_name: 'Tuition',
            base_amount: '30000.00',
            structure_discount_amount: '2000.00',
            student_discount_amount: '0.00',
            net_amount: '28000.00',
          },
        ]);
        expect(
          row.instalments.map((i) => [i.instalment_no, i.due_date, i.amount_due, i.amount_paid]),
        ).toEqual([
          [1, '2026-06-15', '13333.33', '0.00'],
          [2, '2026-09-15', '13333.33', '0.00'],
          [3, '2026-12-15', '13333.34', '0.00'],
        ]);
      }
      expect(rows.map((row) => row.student_id).toSorted()).toEqual([diya, eshan, farah].toSorted());
    });

    it('lets an Institution Admin add, and writes one audit entry with what the structure bills', async () => {
      const structure = await added(await add({}, firstAdmin.token));
      const entries = await audit(structure.id);
      expect(entries.map((entry) => entry.action)).toEqual(['fee_structure.created']);
      expect(entries[0]).toMatchObject({ institution_id: first, society_id: societyA });
      expect(entries[0]!.new_values).toMatchObject({
        total_amount: '40000.00',
        instalment_count: 3,
        affected_students: 3,
      });
    });

    it('adds a section structure that takes its students over from the class structure', async () => {
      const classStructure = await added(await add());
      const one = await accountOf(diya);
      // Diya has a discount of her own on Tuition and a concession, which carry over by category name.
      await database.transaction(asOwner(), async (tx) => {
        await tx
          .updateTable('student_fee_account_lines')
          .set({ student_discount_amount: '1000.00' })
          .where('fee_account_id', '=', one!.id)
          .where(
            'fee_structure_category_id',
            'in',
            tx
              .selectFrom('fee_structure_categories')
              .select('id')
              .where('fee_structure_id', '=', classStructure.id)
              .where('category_name', '=', 'Tuition'),
          )
          .execute();
        await tx
          .updateTable('student_fee_accounts')
          .set({
            category_discount_amount: '3000.00',
            additional_concession_amount: '5000.00',
            concession_note: 'Sibling',
            total_payable_amount: '34000.00',
          })
          .where('id', '=', one!.id)
          .execute();
      });

      const sectionStructure = await added(
        await addForSection(sectionA, {
          categories: categories(['Tuition', '36000.00', '3000.00'], ['Lab', '4000.00']),
          instalments: [{ instalmentNo: 1, dueDate: '2026-07-01' }],
        }),
      );
      expect(sectionStructure).toMatchObject({
        sectionId: sectionA,
        applyTo: 2,
        totalAmount: '37000.00',
        instalmentCount: 1,
        affectedStudentCount: 2,
      });

      const rows = await accounts();
      expect(rows).toHaveLength(3);
      const diyaAccount = rows.find((row) => row.student_id === diya)!;
      expect(diyaAccount).toMatchObject({
        id: one!.id,
        fee_structure_id: sectionStructure.id,
        base_amount: '40000.00',
        category_discount_amount: '4000.00',
        additional_concession_amount: '5000.00',
        concession_note: 'Sibling',
        total_payable_amount: '31000.00',
      });
      expect(
        diyaAccount.lines.map((line) => [line.category_name, line.student_discount_amount]),
      ).toEqual([
        ['Lab', '0.00'],
        ['Tuition', '1000.00'],
      ]);
      expect(diyaAccount.instalments).toMatchObject([
        { instalment_no: 1, due_date: '2026-07-01', amount_due: '31000.00' },
      ]);
      const eshanAccount = rows.find((row) => row.student_id === eshan)!;
      expect(eshanAccount).toMatchObject({
        fee_structure_id: sectionStructure.id,
        total_payable_amount: '37000.00',
        additional_concession_amount: '0.00',
      });
      // The student of the other section stays on the class structure, with the class's three instalments.
      const farahAccount = rows.find((row) => row.student_id === farah)!;
      expect(farahAccount).toMatchObject({
        fee_structure_id: classStructure.id,
        total_payable_amount: '40000.00',
      });
      expect(farahAccount.instalments).toHaveLength(3);
    });

    it('does not bill a section that has a structure of its own when a class structure is added later', async () => {
      const sectionStructure = await added(await addForSection(sectionA));
      expect(sectionStructure.affectedStudentCount).toBe(2);
      const classStructure = await added(
        await add({ categories: categories(['Tuition', '10000.00']) }),
      );
      expect(classStructure.affectedStudentCount).toBe(1);
      const rows = await accounts();
      expect(rows).toHaveLength(3);
      expect(rows.find((row) => row.student_id === diya)!.fee_structure_id).toBe(
        sectionStructure.id,
      );
      expect(rows.find((row) => row.student_id === eshan)!.fee_structure_id).toBe(
        sectionStructure.id,
      );
      expect(rows.find((row) => row.student_id === farah)!.fee_structure_id).toBe(
        classStructure.id,
      );
    });

    it('bills nobody for a section with no students, and answers an affected count of zero', async () => {
      const empty = await kit.section(
        owner.token,
        classId,
        (await kit.masters(admin, 'predefined-sections')).find((c) => c.code === 'C')!.id,
      );
      const structure = await added(await addForSection(empty));
      expect(structure.affectedStudentCount).toBe(0);
      expect(await accounts()).toEqual([]);
    });

    it('splits a total that does not divide into instalments with the odd paise in the last', async () => {
      await added(
        await add({
          categories: categories(['Tuition', '100.00']),
          instalments: [
            { instalmentNo: 1, dueDate: '2026-06-15' },
            { instalmentNo: 2, dueDate: '2026-07-15' },
            { instalmentNo: 3, dueDate: '2026-08-15' },
          ],
        }),
      );
      const row = (await accounts())[0]!;
      expect(row.instalments.map((i) => i.amount_due)).toEqual(['33.33', '33.33', '33.34']);
    });

    it('takes a structure whose discount is the whole amount, with a total of zero', async () => {
      const structure = await added(
        await add({ categories: categories(['Scholarship', '500.00', '500.00']) }),
      );
      expect(structure.totalAmount).toBe('0.00');
      const row = (await accounts())[0]!;
      expect(row).toMatchObject({ total_payable_amount: '0.00', payment_status: 3 });
      expect(row.instalments.map((i) => i.amount_due)).toEqual(['0.00', '0.00', '0.00']);
    });

    it('refuses a second structure for the class or the section (409 FEE_STRUCTURE_EXISTS), and writes nothing', async () => {
      await added(await add());
      await added(await addForSection(sectionA));
      const again = await add();
      expect([again.status, again.body.code]).toEqual([409, 'FEE_STRUCTURE_EXISTS']);
      const againSection = await addForSection(sectionA);
      expect([againSection.status, againSection.body.code]).toEqual([409, 'FEE_STRUCTURE_EXISTS']);
      const { count } = (
        await database.transaction(asOwner(), (tx) =>
          sql<{ count: number }>`select count(*)::int as count from fee_structures`.execute(tx),
        )
      ).rows[0]!;
      expect(count).toBe(2);
    });

    it('lets one of two structures added at once win (201 and 409), with one account per student', async () => {
      const results = await Promise.all([add(), add(), add()]);
      expect(results.map((res) => res.status).toSorted()).toEqual([201, 409, 409]);
      expect(await accounts()).toHaveLength(3);
    });

    it('lets a class structure and a section structure added at once both bill every student once', async () => {
      const results = await Promise.all([add(), addForSection(sectionA)]);
      expect(results.map((res) => res.status)).toEqual([201, 201]);
      const rows = await accounts();
      expect(rows).toHaveLength(3);
      const sectionStructureId = (results[1]!.body.data as unknown as Structure).id;
      expect(rows.find((row) => row.student_id === diya)!.fee_structure_id).toBe(
        sectionStructureId,
      );
      expect(rows.find((row) => row.student_id === eshan)!.fee_structure_id).toBe(
        sectionStructureId,
      );
    });

    it('refuses a section structure that would leave a student paid more than the fees (422 WOULD_OVERPAY), and writes nothing', async () => {
      await added(await add());
      const account = (await accountOf(diya))!;
      await pay(account.id, '30000.00');
      const res = await addForSection(sectionA, {
        categories: categories(['Tuition', '20000.00']),
      });
      expect([res.status, res.body.code]).toEqual([422, 'WOULD_OVERPAY']);
      expect(res.body.data).toEqual({ studentEnrolmentIds: [await enrolmentOf(diya)] });
      const rows = await accounts();
      expect(rows.every((row) => row.total_payable_amount === '40000.00')).toBe(true);
      const { count } = (
        await database.transaction(asOwner(), (tx) =>
          sql<{ count: number }>`select count(*)::int as count from fee_structures`.execute(tx),
        )
      ).rows[0]!;
      expect(count).toBe(1);
    });

    it('moves a student who has paid to a section structure that still covers what was paid', async () => {
      await added(await add());
      const account = (await accountOf(diya))!;
      await pay(account.id, '15000.00');
      await added(
        await addForSection(sectionA, { categories: categories(['Tuition', '20000.00']) }),
      );
      const moved = (await accountOf(diya))!;
      expect(moved).toMatchObject({
        total_payable_amount: '20000.00',
        paid_amount: '15000.00',
        balance_amount: '5000.00',
        payment_status: 2,
      });
      // What was paid fills the oldest instalment first (3 of 6666.66, 6666.66, 6666.68).
      expect(moved.instalments.map((i) => i.amount_paid)).toEqual([
        '6666.66',
        '6666.66',
        '1666.68',
      ]);
    });

    it('keeps no audit entry for a refused request', async () => {
      await added(await add());
      const before = (
        await database.transaction(asOwner(), (tx) =>
          sql<{ count: number }>`select count(*)::int as count from fee_structures`.execute(tx),
        )
      ).rows[0]!.count;
      expect((await add()).status).toBe(409);
      const entries = await readAuditRows<{ action: string }>(
        ownerDb,
        sql`action = 'fee_structure.created' and society_id = ${societyA}`,
      );
      expect(entries).toHaveLength(before);
    });

    it('writes an audit entry for each account a section structure takes over, with what it held before and after', async () => {
      const classStructure = await added(await add());
      const one = (await accountOf(diya))!;
      const two = (await accountOf(eshan))!;
      await setRow(
        sql`update student_fee_accounts
               set additional_concession_amount = 5000.00, concession_note = 'Sibling',
                   total_payable_amount = 35000.00
             where id = ${one.id}`,
      );
      const sectionStructure = await added(
        await addForSection(sectionA, { categories: categories(['Tuition', '4000.00']) }),
      );
      const entries = await rebilled(one.id);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ institution_id: first, society_id: societyA });
      expect(entries[0]!.old_values).toMatchObject({
        fee_structure_id: classStructure.id,
        total_payable_amount: '35000.00',
        additional_concession_amount: '5000.00',
      });
      expect(entries[0]!.new_values).toMatchObject({
        fee_structure_id: sectionStructure.id,
        total_payable_amount: '0.00',
        additional_concession_amount: '4000.00',
      });
      const others = await rebilled(two.id);
      expect(others).toHaveLength(1);
      expect(others[0]!.old_values).toMatchObject({
        fee_structure_id: classStructure.id,
        total_payable_amount: '40000.00',
      });
      expect(others[0]!.new_values).toMatchObject({
        fee_structure_id: sectionStructure.id,
        total_payable_amount: '4000.00',
      });
      // The student of the other section stays as they were and has no entry.
      expect(await rebilled((await accountOf(farah))!.id)).toEqual([]);
    });

    it('writes no entry for a new account, nor for a section structure that is refused', async () => {
      await added(await add());
      expect(await allRebilled()).toEqual([]);
      await pay((await accountOf(diya))!.id, '30000.00');
      const res = await addForSection(sectionA, {
        categories: categories(['Tuition', '20000.00']),
      });
      expect(res.status).toBe(422);
      expect(await allRebilled()).toEqual([]);
    });

    it('refuses a student who has paid one paisa more than the new total, and takes one who has paid exactly the total', async () => {
      await added(await add());
      const account = (await accountOf(diya))!;
      await pay(account.id, '30000.01');
      const tooMuch = await addForSection(sectionA, {
        categories: categories(['Tuition', '30000.00']),
      });
      expect([tooMuch.status, tooMuch.body.code]).toEqual([422, 'WOULD_OVERPAY']);
      expect(tooMuch.body.data).toEqual({ studentEnrolmentIds: [await enrolmentOf(diya)] });
      expect((await accountOf(diya))!.total_payable_amount).toBe('40000.00');
      await setRow(
        sql`update student_fee_accounts set paid_amount = 30000.00 where id = ${account.id}`,
      );
      const exactly = await addForSection(sectionA, {
        categories: categories(['Tuition', '30000.00']),
      });
      expect(exactly.status).toBe(201);
      expect(await accountOf(diya)).toMatchObject({
        total_payable_amount: '30000.00',
        paid_amount: '30000.00',
        balance_amount: '0.00',
        payment_status: 3,
      });
    });

    it('does not bill a student whose enrolment is cancelled, nor a deactivated student', async () => {
      const place = { academicYearId: year, classId, sectionId: sectionA };
      const gita = (await kit.student(owner.token, first, place, { firstName: 'Gita' })).id;
      const hari = (await kit.student(owner.token, first, place, { firstName: 'Hari' })).id;
      await setRow(sql`update student_enrolments set status = 0 where student_id = ${gita}`);
      succeeded(
        await api('delete', `/v1/students/${hari}?reason=1`, owner.token),
        200,
        'deactivate the student',
      );
      // Hari left, which does not cancel the enrolment: only the student's own status keeps them off the roll.
      const kept = await setRow(
        sql<{ status: number }>`select status from student_enrolments where student_id = ${hari}`,
      );
      expect(kept.rows).toEqual([{ status: 1 }]);

      expect((await added(await add())).affectedStudentCount).toBe(3);
      expect((await added(await addForSection(sectionA))).affectedStudentCount).toBe(2);
      const billed = (await accounts()).map((row) => row.student_id).toSorted();
      expect(billed).toEqual([diya, eshan, farah].toSorted());
    });

    it('bills a student who moved to another section by the section they sit in now', async () => {
      succeeded(
        await api('patch', `/v1/students/${eshan}/placement`, owner.token, {
          sectionId: sectionB,
          rollNumber: '9',
        }),
        200,
        'move the student',
      );
      // Eshan sat in section A until 9 June and in section B from 10 June: two placements, the later one is B.
      const enrolment = await enrolmentOf(eshan);
      await setRow(
        sql`update student_section_placements set start_date = '2026-06-10'
             where student_enrolment_id = ${enrolment}`,
      );
      await setRow(
        sql`insert into student_section_placements
              (society_id, institution_id, academic_year_id, student_enrolment_id, class_id, section_id,
               roll_number, start_date, end_date)
            values (${societyA}, ${first}, ${year}, ${enrolment}, ${classId}, ${sectionA}, 'old',
                    '2026-06-01', '2026-06-09')`,
      );
      const forB = await added(await addForSection(sectionB));
      expect(forB.affectedStudentCount).toBe(2);
      const forA = await added(await addForSection(sectionA));
      expect(forA.affectedStudentCount).toBe(1);
      const rows = await accounts();
      expect(rows.find((row) => row.student_id === eshan)!.fee_structure_id).toBe(forB.id);
      expect(rows.find((row) => row.student_id === farah)!.fee_structure_id).toBe(forB.id);
      expect(rows.find((row) => row.student_id === diya)!.fee_structure_id).toBe(forA.id);
    });

    it('refuses a section that is deactivated (422 REFERENCE_INACTIVE)', async () => {
      const empty = await kit.section(
        owner.token,
        classId,
        (await kit.masters(admin, 'predefined-sections')).find((c) => c.code === 'C')!.id,
      );
      succeeded(await api('delete', `/v1/sections/${empty}`, owner.token), 200, 'section');
      const res = await addForSection(empty);
      expect([res.status, res.body.code]).toEqual([422, 'REFERENCE_INACTIVE']);
      expect(fieldsOf(res)).toEqual({ sectionId: 'REFERENCE_INACTIVE' });
      expect(await accounts()).toEqual([]);
    });

    it('drops the instalment amounts an admin set when the account moves to another structure', async () => {
      await added(await add());
      const account = (await accountOf(diya))!;
      await setRow(
        sql`update student_fee_instalments set amount_due = 10000.00, is_amount_overridden = true
             where fee_account_id = ${account.id} and instalment_no = 1`,
      );
      await setRow(
        sql`update student_fee_instalments set amount_due = 30000.00
             where fee_account_id = ${account.id} and instalment_no = 2`,
      );
      await added(
        await addForSection(sectionA, { categories: categories(['Tuition', '20000.00']) }),
      );
      const moved = (await accountOf(diya))!;
      expect(moved.instalments.map((i) => [i.amount_due, i.is_amount_overridden])).toEqual([
        ['6666.66', false],
        ['6666.66', false],
        ['6666.68', false],
      ]);
    });

    it('drops the concession note when the new structure trims the concession to nothing', async () => {
      await added(await add());
      const account = (await accountOf(diya))!;
      await setRow(
        sql`update student_fee_accounts
               set additional_concession_amount = 5000.00, concession_note = 'Sibling',
                   total_payable_amount = 35000.00
             where id = ${account.id}`,
      );
      await added(
        await addForSection(sectionA, {
          categories: categories(['Scholarship', '800.00', '800.00']),
        }),
      );
      expect(await accountOf(diya)).toMatchObject({
        additional_concession_amount: '0.00',
        concession_note: null,
        total_payable_amount: '0.00',
      });
    });

    it('refuses a teacher and a parent (403), an Admin of another Institution and another Society (404)', async () => {
      expect((await add({}, teacherToken)).status).toBe(403);
      expect((await add({}, parentToken)).status).toBe(403);
      expect((await add({}, secondAdmin.token)).status).toBe(404);
      expect((await add({}, otherOwner.token)).status).toBe(404);
      expect((await add({ institutionId: missing })).status).toBe(404);
      expect(await accounts()).toEqual([]);
    });

    it('refuses what is not a structure (400)', async () => {
      const cases: [object, Record<string, string>][] = [
        [{ academicYearId: undefined }, { academicYearId: 'REQUIRED' }],
        [{ classId: undefined }, { classId: 'REQUIRED' }],
        [{ applyTo: 3 }, { applyTo: 'INVALID_CODE' }],
        [{ applyTo: '1' }, { applyTo: 'INVALID_TYPE' }],
        [{ applyTo: 2 }, { sectionId: 'REQUIRED' }],
        [{ sectionId: sectionA }, { sectionId: 'FIELD_NOT_ALLOWED' }],
        [{ categories: [] }, { categories: 'TOO_FEW' }],
        [{ instalments: [] }, { instalments: 'TOO_FEW' }],
        [
          { categories: categories(['Tuition', '10.00', '10.01']) },
          { 'categories[0].discountAmount': 'OUT_OF_RANGE' },
        ],
        [
          { categories: categories(['Tuition', '0.00']) },
          { 'categories[0].amount': 'OUT_OF_RANGE' },
        ],
        [
          { categories: categories(['Tuition', '10']) },
          { 'categories[0].amount': 'INVALID_FORMAT' },
        ],
        [
          { categories: categories(['Tuition', '10.5']) },
          { 'categories[0].amount': 'INVALID_FORMAT' },
        ],
        [
          { categories: categories(['Tuition', '-5.00']) },
          { 'categories[0].amount': 'INVALID_FORMAT' },
        ],
        [
          { categories: [{ categoryName: 'Tuition', amount: 100 }] },
          { 'categories[0].amount': 'INVALID_TYPE' },
        ],
        [{ categories: categories(['', '10.00']) }, { 'categories[0].categoryName': 'REQUIRED' }],
        [
          { categories: categories(['x'.repeat(61), '10.00']) },
          { 'categories[0].categoryName': 'TOO_LONG' },
        ],
        [
          { categories: categories(['Tuition', '9999999999.99'], ['Books', '0.01']) },
          { categories: 'OUT_OF_RANGE' },
        ],
        [
          { instalments: [{ instalmentNo: 2, dueDate: '2026-06-15' }] },
          { 'instalments[0].instalmentNo': 'INVALID_VALUE' },
        ],
        [
          { instalments: [{ instalmentNo: 1, dueDate: '2026-6-15' }] },
          { 'instalments[0].dueDate': 'INVALID_FORMAT' },
        ],
        [{ status: 0 }, { status: 'FIELD_NOT_ALLOWED' }],
      ];
      for (const [fields, expected] of cases) {
        const res = await add(fields);
        expect([res.status, fieldsOf(res)]).toEqual([400, expected]);
      }
      expect(await accounts()).toEqual([]);
    });

    it('accepts the largest amounts the columns hold, and refuses more', async () => {
      const biggest = await added(
        await add({ categories: categories(['Tuition', '9999999999.99']) }),
      );
      expect(biggest.totalAmount).toBe('9999999999.99');
      const more = await addForSection(sectionA, {
        categories: categories(['Tuition', '10000000000.00']),
      });
      expect([more.status, fieldsOf(more)]).toEqual([
        400,
        { 'categories[0].amount': 'INVALID_FORMAT' },
      ]);
    });

    it('refuses a name used twice, in any letter case (409 DUPLICATE_CATEGORY)', async () => {
      const res = await add({ categories: categories(['Tuition', '10.00'], ['TUITION', '20.00']) });
      expect([res.status, res.body.code]).toEqual([409, 'DUPLICATE_CATEGORY']);
      expect(await accounts()).toEqual([]);
    });

    it('refuses instalment dates outside the year or not in order (422)', async () => {
      const outside = await add({ instalments: [{ instalmentNo: 1, dueDate: '2027-04-01' }] });
      expect([outside.status, outside.body.code]).toEqual([422, 'INSTALMENT_DATE_OUTSIDE_YEAR']);
      const before = await add({ instalments: [{ instalmentNo: 1, dueDate: '2026-05-31' }] });
      expect([before.status, before.body.code]).toEqual([422, 'INSTALMENT_DATE_OUTSIDE_YEAR']);
      const same = await add({
        instalments: [
          { instalmentNo: 1, dueDate: '2026-08-01' },
          { instalmentNo: 2, dueDate: '2026-08-01' },
        ],
      });
      expect([same.status, same.body.code]).toEqual([422, 'INSTALMENT_DATES_NOT_ASCENDING']);
      const edges = await add({
        instalments: [
          { instalmentNo: 1, dueDate: '2026-06-01' },
          { instalmentNo: 2, dueDate: '2027-03-31' },
        ],
      });
      expect(edges.status).toBe(201);
    });

    it('refuses a section that is not in the class (422), and a class, section or year that is not there (404)', async () => {
      const otherClass = await kit.klass(
        owner.token,
        first,
        (await kit.masters(admin, 'predefined-classes')).find((c) => c.code === 'C09')!.id,
      );
      const otherSection = await kit.section(owner.token, otherClass, sectionCodeA);
      const res = await addForSection(otherSection);
      expect([res.status, res.body.code]).toEqual([422, 'SECTION_NOT_IN_CLASS']);
      expect((await addForSection(missing)).status).toBe(404);
      expect((await add({ classId: missing })).status).toBe(404);
      expect((await add({ academicYearId: missing })).status).toBe(404);
      expect(await accounts()).toEqual([]);
    });

    it('refuses a class, a section or a year of another Institution of the Society (404)', async () => {
      const secondYear = await kit.year(owner.token, second);
      const secondClass = await kit.klass(owner.token, second, predefinedClass);
      const secondSection = await kit.section(owner.token, secondClass, sectionCodeA);
      expect((await add({ classId: secondClass })).status).toBe(404);
      expect((await add({ academicYearId: secondYear })).status).toBe(404);
      expect((await addForSection(secondSection)).status).toBe(404);
    });
  });

  describe('FEE-01 the structure that applies', () => {
    it('answers the class structure for a class, the section’s own for its section, else the class’s', async () => {
      const classStructure = await added(await add());
      const sectionStructure = await added(
        await addForSection(sectionA, { categories: categories(['Tuition', '999.00']) }),
      );
      const forClass = await applying(`institutionId=${first}&classId=${classId}`);
      expect([forClass.status, forClass.body.code]).toEqual([200, 'OK']);
      expect((forClass.body.data as unknown as Structure).id).toBe(classStructure.id);
      const forA = await applying(
        `institutionId=${first}&classId=${classId}&sectionId=${sectionA}`,
      );
      expect((forA.body.data as unknown as Structure).id).toBe(sectionStructure.id);
      const forB = await applying(
        `institutionId=${first}&classId=${classId}&sectionId=${sectionB}`,
      );
      expect((forB.body.data as unknown as Structure).id).toBe(classStructure.id);
      expect(forA.body.data).toMatchObject({
        totalAmount: '999.00',
        categories: [{ categoryName: 'Tuition', amount: '999.00', discountAmount: '0.00' }],
      });
    });

    it('answers 200 with no data and NO_FEE_STRUCTURE when nothing applies', async () => {
      const res = await applying(`institutionId=${first}&classId=${classId}`);
      expect([res.status, res.body.code, res.body.data]).toEqual([200, 'NO_FEE_STRUCTURE', null]);
      await added(await addForSection(sectionA));
      const other = await applying(
        `institutionId=${first}&classId=${classId}&sectionId=${sectionB}`,
      );
      expect([other.status, other.body.code, other.body.data]).toEqual([
        200,
        'NO_FEE_STRUCTURE',
        null,
      ]);
    });

    it('reads the year named, or the current year, and 404 for a year of another Institution', async () => {
      const next = await kit.year(owner.token, first, {
        name: '2027-2028',
        startDate: '2027-04-01',
        endDate: '2028-03-31',
      });
      const structure = await added(await add());
      const named = await applying(
        `institutionId=${first}&classId=${classId}&academicYearId=${year}`,
      );
      expect((named.body.data as unknown as Structure).id).toBe(structure.id);
      const nextYear = await applying(
        `institutionId=${first}&classId=${classId}&academicYearId=${next}`,
      );
      expect(nextYear.body.code).toBe('NO_FEE_STRUCTURE');
      const foreign = await kit.year(owner.token, second);
      expect(
        (await applying(`institutionId=${first}&classId=${classId}&academicYearId=${foreign}`))
          .status,
      ).toBe(404);
    });

    it('lets the Admin read, and refuses a teacher and a parent (403), another Institution and Society (404), and a bad query (400)', async () => {
      await added(await add());
      const query = `institutionId=${first}&classId=${classId}`;
      expect((await applying(query, firstAdmin.token)).status).toBe(200);
      expect((await applying(query, teacherToken)).status).toBe(403);
      expect((await applying(query, parentToken)).status).toBe(403);
      expect((await applying(query, secondAdmin.token)).status).toBe(404);
      expect((await applying(query, otherOwner.token)).status).toBe(404);
      const bad = await applying(`institutionId=${first}`);
      expect([bad.status, fieldsOf(bad)]).toEqual([400, { classId: 'REQUIRED' }]);
      const none = await applying(`classId=${classId}`);
      expect([none.status, fieldsOf(none)]).toEqual([400, { institutionId: 'REQUIRED' }]);
      expect((await applying(`${query}&sectionId=${missing}`)).status).toBe(404);
      expect((await applying(`institutionId=${first}&classId=${missing}`)).status).toBe(404);
    });
  });

  describe('FEE-03 one structure', () => {
    it('answers a structure by its ID with its categories and plan', async () => {
      const structure = await added(await add());
      const res = await api('get', `/v1/fee-structures/${structure.id}`, firstAdmin.token);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        id: structure.id,
        totalAmount: '40000.00',
        categories: [{ categoryName: 'Tuition' }, { categoryName: 'Transport' }],
        instalments: [{ instalmentNo: 1 }, { instalmentNo: 2 }, { instalmentNo: 3 }],
        version: 1,
      });
      expect((res.body.data as Record<string, unknown>).affectedStudentCount).toBeUndefined();
    });

    it('refuses a teacher and a parent (403), others (404), and an ID that is not there', async () => {
      const structure = await added(await add());
      const path = `/v1/fee-structures/${structure.id}`;
      expect((await api('get', path, teacherToken)).status).toBe(403);
      expect((await api('get', path, parentToken)).status).toBe(403);
      expect((await api('get', path, secondAdmin.token)).status).toBe(404);
      expect((await api('get', path, otherOwner.token)).status).toBe(404);
      expect((await api('get', `/v1/fee-structures/${missing}`, owner.token)).status).toBe(404);
      expect((await api('get', '/v1/fee-structures/not-an-id', owner.token)).status).toBe(404);
    });
  });

  describe('FEE-04 edit', () => {
    it('reprices, renames, adds and removes categories, and recomputes every account under the structure', async () => {
      const structure = await added(await add());
      const before = (await accountOf(diya))!;
      // Diya has her own discount on Transport, which stays while the category does.
      await database.transaction(asOwner(), async (tx) => {
        await tx
          .updateTable('student_fee_account_lines')
          .set({ student_discount_amount: '500.00' })
          .where('fee_account_id', '=', before.id)
          .where('fee_structure_category_id', '=', idOf(structure, 'Transport'))
          .execute();
        await tx
          .updateTable('student_fee_accounts')
          .set({
            category_discount_amount: '2500.00',
            total_payable_amount: '39500.00',
          })
          .where('id', '=', before.id)
          .execute();
      });
      const res = await edit(structure.id, {
        version: 1,
        categories: sentBack(
          structure,
          {
            Tuition: { categoryName: 'Tuition fee', amount: '32000.00', discountAmount: '2000.00' },
          },
          [{ categoryName: 'Lab', amount: '1500.00' }],
        ),
      });
      expect(res.status).toBe(200);
      const edited = res.body.data as unknown as Structure;
      expect(edited).toMatchObject({
        version: 2,
        totalAmount: '43500.00',
        affectedStudentCount: 3,
        categories: [
          { categoryName: 'Tuition fee', amount: '32000.00' },
          { categoryName: 'Transport', amount: '12000.00' },
          { categoryName: 'Lab', amount: '1500.00' },
        ],
      });
      expect(edited.categories[0]!.id).toBe(idOf(structure, 'Tuition'));
      const rows = await accounts();
      expect(rows).toHaveLength(3);
      const diyaAccount = rows.find((row) => row.student_id === diya)!;
      expect(diyaAccount).toMatchObject({
        id: before.id,
        base_amount: '45500.00',
        category_discount_amount: '2500.00',
        total_payable_amount: '43000.00',
        version: 3,
      });
      expect(
        diyaAccount.lines.map((line) => [line.category_name, line.student_discount_amount]),
      ).toEqual([
        ['Lab', '0.00'],
        ['Transport', '500.00'],
        ['Tuition fee', '0.00'],
      ]);
      expect(diyaAccount.instalments.map((i) => i.amount_due)).toEqual([
        '14333.33',
        '14333.33',
        '14333.34',
      ]);
      const eshanAccount = rows.find((row) => row.student_id === eshan)!;
      expect(eshanAccount.total_payable_amount).toBe('43500.00');
      const entries = await audit(structure.id);
      expect(entries.map((entry) => entry.action)).toEqual([
        'fee_structure.created',
        'fee_structure.updated',
      ]);
      // Each of the three accounts is audited with what it held before and after the edit.
      const rebills = await rebilled(diyaAccount.id);
      expect(rebills).toHaveLength(1);
      expect(rebills[0]!.old_values).toMatchObject({ total_payable_amount: '39500.00' });
      expect(rebills[0]!.new_values).toMatchObject({ total_payable_amount: '43000.00' });
      expect(entries[1]!.old_values).toMatchObject({ total_amount: '40000.00' });
      expect(entries[1]!.new_values).toMatchObject({
        total_amount: '43500.00',
        affected_students: 3,
        paid_accounts: 0,
      });
    });

    it('takes a category off the accounts when it is removed, and frees its name', async () => {
      const structure = await added(await add());
      const res = await edit(structure.id, {
        version: 1,
        categories: sentBack(structure, { Transport: null }, [
          { categoryName: 'Transport', amount: '999.00' },
        ]),
      });
      expect(res.status).toBe(200);
      const rows = await accounts();
      for (const row of rows) {
        expect(row.lines.map((line) => [line.category_name, line.base_amount])).toEqual([
          ['Transport', '999.00'],
          ['Tuition', '30000.00'],
        ]);
        expect(row.total_payable_amount).toBe('28999.00');
      }
    });

    it('lets two categories swap names', async () => {
      const structure = await added(await add());
      const res = await edit(structure.id, {
        version: 1,
        categories: sentBack(structure, {
          Tuition: { categoryName: 'Transport' },
          Transport: { categoryName: 'Tuition' },
        }),
      });
      expect(res.status).toBe(200);
      expect((res.body.data as unknown as Structure).categories.map((c) => c.categoryName)).toEqual(
        ['Transport', 'Tuition'],
      );
    });

    it('changes the dates, keeping the amounts an admin set while the count is the same', async () => {
      const structure = await added(await add());
      const before = (await accountOf(diya))!;
      await database.transaction(asOwner(), async (tx) => {
        await tx
          .updateTable('student_fee_instalments')
          .set({ amount_due: '20000.00', is_amount_overridden: true })
          .where('fee_account_id', '=', before.id)
          .where('instalment_no', '=', 1)
          .execute();
        await tx
          .updateTable('student_fee_instalments')
          .set({ amount_due: '10000.00' })
          .where('fee_account_id', '=', before.id)
          .where('instalment_no', '=', 2)
          .execute();
        await tx
          .updateTable('student_fee_instalments')
          .set({ amount_due: '10000.00' })
          .where('fee_account_id', '=', before.id)
          .where('instalment_no', '=', 3)
          .execute();
      });
      const moved = await edit(structure.id, {
        version: 1,
        instalments: [
          { instalmentNo: 1, dueDate: '2026-07-01' },
          { instalmentNo: 2, dueDate: '2026-10-01' },
          { instalmentNo: 3, dueDate: '2027-01-01' },
        ],
      });
      expect(moved.status).toBe(200);
      expect((moved.body.data as unknown as Structure).instalments.map((i) => i.dueDate)).toEqual([
        '2026-07-01',
        '2026-10-01',
        '2027-01-01',
      ]);
      const kept = (await accountOf(diya))!;
      expect(
        kept.instalments.map((i) => [i.due_date, i.amount_due, i.is_amount_overridden]),
      ).toEqual([
        ['2026-07-01', '20000.00', true],
        ['2026-10-01', '10000.00', false],
        ['2027-01-01', '10000.00', false],
      ]);
      // Another student's, never touched, stay equal.
      expect((await accountOf(eshan))!.instalments.map((i) => i.amount_due)).toEqual([
        '13333.33',
        '13333.33',
        '13333.34',
      ]);
      // A different count drops what the admin set, and a shorter plan takes the later instalments away.
      const shorter = await edit(structure.id, {
        version: 2,
        instalments: [
          { instalmentNo: 1, dueDate: '2026-07-01' },
          { instalmentNo: 2, dueDate: '2026-10-01' },
        ],
      });
      expect(shorter.status).toBe(200);
      expect(shorter.body.data).toMatchObject({ instalmentCount: 2, version: 3 });
      const reset = (await accountOf(diya))!;
      expect(
        reset.instalments.map((i) => [i.instalment_no, i.amount_due, i.is_amount_overridden]),
      ).toEqual([
        [1, '20000.00', false],
        [2, '20000.00', false],
      ]);
    });

    it('answers a request that changes nothing with the structure as it is, writing and auditing nothing', async () => {
      const structure = await added(await add());
      const res = await edit(structure.id, {
        version: 1,
        categories: sentBack(structure),
        instalments: structure.instalments,
      });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ version: 1, totalAmount: '40000.00' });
      expect((await edit(structure.id, { version: 1 })).status).toBe(200);
      expect((await accountOf(diya))!.version).toBe(1);
      expect((await audit(structure.id)).map((entry) => entry.action)).toEqual([
        'fee_structure.created',
      ]);
    });

    it('takes an edit that changes only a discount, and recomputes the accounts', async () => {
      const structure = await added(await add());
      const res = await edit(structure.id, {
        version: 1,
        categories: sentBack(structure, { Transport: { discountAmount: '1000.00' } }),
      });
      expect(res.body.data).toMatchObject({ version: 2, totalAmount: '39000.00' });
      for (const row of await accounts()) {
        expect(row).toMatchObject({
          base_amount: '42000.00',
          category_discount_amount: '3000.00',
          total_payable_amount: '39000.00',
        });
        expect(row.lines.map((line) => line.structure_discount_amount)).toEqual([
          '1000.00',
          '2000.00',
        ]);
      }
    });

    it('takes an edit that changes only the order of the categories', async () => {
      const structure = await added(await add());
      const res = await edit(structure.id, {
        version: 1,
        categories: sentBack(structure, {
          Tuition: { displayOrder: 1 },
          Transport: { displayOrder: 0 },
        }),
      });
      expect(res.status).toBe(200);
      const edited = res.body.data as unknown as Structure;
      expect([edited.version, edited.categories.map((c) => c.categoryName)]).toEqual([
        2,
        ['Transport', 'Tuition'],
      ]);
      const rows = await database.transaction(asOwner(), (tx) =>
        tx
          .selectFrom('fee_structure_categories')
          .select(['category_name', 'display_order'])
          .where('fee_structure_id', '=', structure.id)
          .orderBy('category_name')
          .execute(),
      );
      expect(rows).toEqual([
        { category_name: 'Transport', display_order: 0 },
        { category_name: 'Tuition', display_order: 1 },
      ]);
    });

    it('takes an edit that only leaves a category out', async () => {
      const structure = await added(await add());
      const res = await edit(structure.id, {
        version: 1,
        categories: sentBack(structure, { Transport: null }),
      });
      expect(res.body.data).toMatchObject({ version: 2, totalAmount: '28000.00' });
      for (const row of await accounts()) {
        expect(row.lines.map((line) => line.category_name)).toEqual(['Tuition']);
        expect(row.total_payable_amount).toBe('28000.00');
      }
    });

    it('refuses to change a structure of a closed academic year (422 REFERENCE_INACTIVE)', async () => {
      const structure = await added(await add());
      await closeYear();
      const res = await edit(structure.id, {
        version: 1,
        categories: sentBack(structure, { Transport: { amount: '13000.00' } }),
      });
      expect([res.status, res.body.code, fieldsOf(res)]).toEqual([
        422,
        'REFERENCE_INACTIVE',
        { academicYearId: 'REFERENCE_INACTIVE' },
      ]);
      // A stale version is still answered first, and nothing was written.
      const stale = await edit(structure.id, { version: 7, categories: sentBack(structure) });
      expect(stale.body.code).toBe('VERSION_CONFLICT');
      expect((await stored(structure.id)).version).toBe(1);
      expect((await accountOf(diya))!.total_payable_amount).toBe('40000.00');
    });

    it('leaves closed accounts as they were', async () => {
      const structure = await added(await add());
      const closed = (await accountOf(farah))!;
      await database.transaction(asOwner(), (tx) =>
        tx
          .updateTable('student_fee_accounts')
          .set({ account_status: 0 })
          .where('id', '=', closed.id)
          .execute(),
      );
      const res = await edit(structure.id, {
        version: 1,
        categories: sentBack(structure, { Transport: { amount: '13000.00' } }),
      });
      expect((res.body.data as unknown as Structure).affectedStudentCount).toBe(2);
      expect(await accountOf(farah)).toMatchObject({
        account_status: 0,
        total_payable_amount: '40000.00',
      });
    });

    it('asks for the confirmation of a payment that landed while the edit waited for the accounts', async () => {
      const structure = await added(await add());
      const account = (await accountOf(diya))!;
      const res = await requestDuringPayment(account.id, () =>
        edit(structure.id, {
          version: 1,
          categories: sentBack(structure, { Transport: { amount: '14000.00' } }),
        }),
      );
      expect([res.status, res.body.code, res.body.data]).toEqual([
        409,
        'CONFIRMATION_REQUIRED',
        { paidAccountCount: 1 },
      ]);
      expect((await stored(structure.id)).version).toBe(1);
    });

    it('asks for a confirmation while students have paid (409 CONFIRMATION_REQUIRED), then recomputes with it', async () => {
      const structure = await added(await add());
      await pay((await accountOf(diya))!.id, '15000.00', 'T/2026-27/000001', 1);
      await pay((await accountOf(eshan))!.id, '2000.00', 'T/2026-27/000002', 2);
      const fields = {
        version: 1,
        categories: sentBack(structure, { Transport: { amount: '14000.00' } }),
      };
      const unconfirmed = await edit(structure.id, fields);
      expect([unconfirmed.status, unconfirmed.body.code, unconfirmed.body.data]).toEqual([
        409,
        'CONFIRMATION_REQUIRED',
        { paidAccountCount: 2 },
      ]);
      expect((await stored(structure.id)).version).toBe(1);
      expect(
        (await edit(structure.id, { ...fields, confirmAffectsPaidAccounts: false })).body.code,
      ).toBe('CONFIRMATION_REQUIRED');
      const confirmed = await edit(structure.id, { ...fields, confirmAffectsPaidAccounts: true });
      expect(confirmed.status).toBe(200);
      const paidAccount = (await accountOf(diya))!;
      expect(paidAccount).toMatchObject({
        total_payable_amount: '42000.00',
        paid_amount: '15000.00',
        balance_amount: '27000.00',
      });
      // What was paid still fills the oldest instalment first.
      expect(paidAccount.instalments.map((i) => i.amount_paid)).toEqual([
        '14000.00',
        '1000.00',
        '0.00',
      ]);
      const entries = await audit(structure.id);
      expect(entries.at(-1)!.new_values).toMatchObject({ paid_accounts: 2 });
    });

    it('refuses a change that would leave a student paid more than the fees (422 WOULD_OVERPAY), and writes nothing', async () => {
      const structure = await added(await add());
      await pay((await accountOf(diya))!.id, '30000.00');
      const res = await edit(structure.id, {
        version: 1,
        confirmAffectsPaidAccounts: true,
        categories: sentBack(structure, {
          Tuition: { amount: '10000.00', discountAmount: '0.00' },
        }),
      });
      expect([res.status, res.body.code]).toEqual([422, 'WOULD_OVERPAY']);
      expect(res.body.data).toEqual({ studentEnrolmentIds: [await enrolmentOf(diya)] });
      expect(await stored(structure.id)).toMatchObject({ version: 1, total_amount: '40000.00' });
      expect((await accountOf(eshan))!.total_payable_amount).toBe('40000.00');
      expect((await audit(structure.id)).map((entry) => entry.action)).toEqual([
        'fee_structure.created',
      ]);
    });

    it('refuses a stale version (409 VERSION_CONFLICT), a name used twice and ids that are not the structure’s', async () => {
      const structure = await added(await add());
      expect(
        (
          await edit(structure.id, {
            version: 1,
            instalments: [{ instalmentNo: 1, dueDate: '2026-08-01' }],
          })
        ).status,
      ).toBe(200);
      const stale = await edit(structure.id, { version: 1, categories: sentBack(structure) });
      expect([stale.status, stale.body.code]).toEqual([409, 'VERSION_CONFLICT']);
      // A stale version is answered first, whatever else is wrong with the lists.
      for (const sent of [
        sentBack(structure, { Transport: { categoryName: 'tuition' } }),
        sentBack(structure, { Transport: { amount: '0.00' } }),
      ]) {
        const answer = await edit(structure.id, { version: 1, categories: sent });
        expect([answer.status, answer.body.code]).toEqual([409, 'VERSION_CONFLICT']);
      }
      const twice = await edit(structure.id, {
        version: 2,
        categories: sentBack(structure, { Transport: { categoryName: 'tuition' } }),
      });
      expect([twice.status, twice.body.code]).toEqual([409, 'DUPLICATE_CATEGORY']);
      const foreign = await edit(structure.id, {
        version: 2,
        categories: sentBack(structure, {}, [
          { id: missing, categoryName: 'Ghost', amount: '1.00' },
        ]),
      });
      expect([foreign.status, fieldsOf(foreign)]).toEqual([
        400,
        { 'categories[2].id': 'INVALID_VALUE' },
      ]);
      const repeated = await edit(structure.id, {
        version: 2,
        categories: [
          ...sentBack(structure),
          { id: idOf(structure, 'Tuition'), categoryName: 'Again', amount: '1.00' },
        ],
      });
      expect(fieldsOf(repeated)).toEqual({ 'categories[2].id': 'INVALID_VALUE' });
      expect((await stored(structure.id)).version).toBe(2);
    });

    it('refuses what is not an edit (400) and dates that do not fit the year (422)', async () => {
      const structure = await added(await add());
      const cases: [object, Record<string, string>][] = [
        [{}, { version: 'REQUIRED' }],
        [{ version: 1, categories: [] }, { categories: 'TOO_FEW' }],
        [{ version: 1, categories: null }, { categories: 'INVALID_TYPE' }],
        [{ version: 1, instalments: null }, { instalments: 'INVALID_TYPE' }],
        [
          { version: 1, confirmAffectsPaidAccounts: null },
          { confirmAffectsPaidAccounts: 'INVALID_TYPE' },
        ],
        [
          { version: 1, confirmAffectsPaidAccounts: 'yes' },
          { confirmAffectsPaidAccounts: 'INVALID_TYPE' },
        ],
        [{ version: 1, classId }, { classId: 'FIELD_NOT_ALLOWED' }],
        [{ version: 1, institutionId: first }, { institutionId: 'FIELD_NOT_ALLOWED' }],
        [
          {
            version: 1,
            categories: sentBack(structure, {
              Tuition: { amount: '0.00', discountAmount: '0.00' },
            }),
          },
          { 'categories[0].amount': 'OUT_OF_RANGE' },
        ],
      ];
      for (const [fields, expected] of cases) {
        const res = await edit(structure.id, fields);
        expect([res.status, fieldsOf(res)]).toEqual([400, expected]);
      }
      const outside = await edit(structure.id, {
        version: 1,
        instalments: [{ instalmentNo: 1, dueDate: '2027-04-01' }],
      });
      expect([outside.status, outside.body.code]).toEqual([422, 'INSTALMENT_DATE_OUTSIDE_YEAR']);
      const unordered = await edit(structure.id, {
        version: 1,
        instalments: [
          { instalmentNo: 1, dueDate: '2026-09-01' },
          { instalmentNo: 2, dueDate: '2026-08-01' },
        ],
      });
      expect([unordered.status, unordered.body.code]).toEqual([
        422,
        'INSTALMENT_DATES_NOT_ASCENDING',
      ]);
      expect((await stored(structure.id)).version).toBe(1);
    });

    it('refuses a teacher and a parent (403), others (404), and a structure that is gone', async () => {
      const structure = await added(await add());
      const fields = { version: 1, instalments: [{ instalmentNo: 1, dueDate: '2026-08-01' }] };
      expect((await edit(structure.id, fields, teacherToken)).status).toBe(403);
      expect((await edit(structure.id, fields, parentToken)).status).toBe(403);
      expect((await edit(structure.id, fields, secondAdmin.token)).status).toBe(404);
      expect((await edit(structure.id, fields, otherOwner.token)).status).toBe(404);
      expect((await edit(missing, fields)).status).toBe(404);
      expect((await edit(structure.id, fields, firstAdmin.token)).status).toBe(200);
      expect((await remove(structure.id)).status).toBe(200);
      expect((await edit(structure.id, { ...fields, version: 2 })).status).toBe(404);
    });

    it('lets an edit and a section structure added at once both finish, with every account right', async () => {
      const structure = await added(await add());
      const [edited, section] = await Promise.all([
        edit(structure.id, {
          version: 1,
          categories: sentBack(structure, { Transport: { amount: '13000.00' } }),
        }),
        addForSection(sectionA, { categories: categories(['Tuition', '5000.00']) }),
      ]);
      expect([edited.status, section.status]).toEqual([200, 201]);
      const rows = await accounts();
      const totals = Object.fromEntries(
        rows.map((row) => [row.student_id, row.total_payable_amount]),
      );
      expect(totals).toEqual({ [diya]: '5000.00', [eshan]: '5000.00', [farah]: '41000.00' });
    });

    it('lets two edits at once finish one after the other, the second on the first’s version', async () => {
      const structure = await added(await add());
      const results = await Promise.all([
        edit(structure.id, {
          version: 1,
          categories: sentBack(structure, { Transport: { amount: '1.00' } }),
        }),
        edit(structure.id, {
          version: 1,
          categories: sentBack(structure, { Transport: { amount: '2.00' } }),
        }),
      ]);
      expect(results.map((res) => res.status).toSorted()).toEqual([200, 409]);
      expect((await stored(structure.id)).version).toBe(2);
      const totals = new Set((await accounts()).map((row) => row.total_payable_amount));
      expect(totals.size).toBe(1);
    });
  });

  describe('FEE-05 deactivate', () => {
    it('deactivates a class structure: its accounts close, it is gone, and a new one opens them again', async () => {
      const structure = await added(await add());
      const before = (await accountOf(diya))!;
      const res = await remove(structure.id, firstAdmin.token);
      expect([res.status, res.body.data]).toEqual([200, { id: structure.id, status: 0 }]);
      expect(await stored(structure.id)).toMatchObject({ status: 0, version: 2 });
      expect((await accounts()).map((row) => row.account_status)).toEqual([0, 0, 0]);
      expect((await remove(structure.id)).status).toBe(404);
      expect((await api('get', `/v1/fee-structures/${structure.id}`, owner.token)).status).toBe(
        404,
      );
      const none = await applying(`institutionId=${first}&classId=${classId}`);
      expect(none.body.code).toBe('NO_FEE_STRUCTURE');
      const entries = await audit(structure.id);
      expect(entries.at(-1)).toMatchObject({ action: 'fee_structure.deactivated' });
      expect(entries.at(-1)!.new_values).toMatchObject({ status: 0, closed_accounts: 3 });
      // Each account that closed has its own entry, with its status before and after.
      const closing = await rebilled((await accounts())[0]!.id);
      expect(closing).toHaveLength(1);
      expect(closing[0]!.old_values).toMatchObject({ account_status: 1 });
      expect(closing[0]!.new_values).toMatchObject({ account_status: 0 });

      const again = await added(await add({ categories: categories(['Tuition', '1000.00']) }));
      expect(again.affectedStudentCount).toBe(3);
      const reopened = (await accountOf(diya))!;
      expect(reopened).toMatchObject({
        id: before.id,
        account_status: 1,
        fee_structure_id: again.id,
        total_payable_amount: '1000.00',
      });
    });

    it('moves the students of a deactivated section structure to the class structure', async () => {
      const classStructure = await added(await add());
      const section = await added(
        await addForSection(sectionA, { categories: categories(['Tuition', '5000.00']) }),
      );
      expect((await accountOf(diya))!.total_payable_amount).toBe('5000.00');
      // Eshan's account is closed: it stays closed, under the section structure, and is not billed again.
      await setRow(
        sql`update student_fee_accounts set account_status = 0 where id = ${(await accountOf(eshan))!.id}`,
      );
      expect((await remove(section.id)).status).toBe(200);
      expect(
        Object.fromEntries(
          (await accounts()).map((row) => [
            row.student_id,
            [row.fee_structure_id, row.account_status, row.total_payable_amount],
          ]),
        ),
      ).toEqual({
        [diya]: [classStructure.id, 1, '40000.00'],
        [eshan]: [section.id, 0, '5000.00'],
        [farah]: [classStructure.id, 1, '40000.00'],
      });
      const entries = await audit(section.id);
      expect(entries.at(-1)!.new_values).toMatchObject({
        moved_to_class_structure: 1,
        closed_accounts: 0,
      });
      // The section can have a structure of its own again.
      expect((await addForSection(sectionA)).status).toBe(201);
    });

    it('refuses to deactivate a structure of a closed academic year (422 REFERENCE_INACTIVE)', async () => {
      const structure = await added(await add());
      await closeYear();
      const res = await remove(structure.id);
      expect([res.status, res.body.code]).toEqual([422, 'REFERENCE_INACTIVE']);
      expect(await stored(structure.id)).toMatchObject({ status: 1, version: 1 });
      expect((await accounts()).map((row) => row.account_status)).toEqual([1, 1, 1]);
    });

    it('closes the accounts of a deactivated section structure when the class has none', async () => {
      const section = await added(await addForSection(sectionA));
      expect((await remove(section.id)).status).toBe(200);
      expect(await accounts()).toMatchObject([{ account_status: 0 }, { account_status: 0 }]);
    });

    it('refuses while a student has an active receipt (409 FEE_STRUCTURE_IN_USE), and allows it once none is active', async () => {
      const structure = await added(await add());
      const account = (await accountOf(diya))!;
      await pay(account.id, '5000.00');
      const inUse = await remove(structure.id);
      expect([inUse.status, inUse.body.code]).toEqual([409, 'FEE_STRUCTURE_IN_USE']);
      expect((await stored(structure.id)).status).toBe(1);
      expect((await accounts()).every((row) => row.account_status === 1)).toBe(true);
      await database.transaction(asOwner(), async (tx) => {
        await tx
          .updateTable('fee_receipts')
          .set({
            receipt_status: 0,
            cancelled_at: new Date(),
            cancelled_by: owner.person,
            cancel_reason: 'Wrong student',
          })
          .where('fee_account_id', '=', account.id)
          .execute();
        await tx
          .updateTable('student_fee_accounts')
          .set({ paid_amount: '0.00' })
          .where('id', '=', account.id)
          .execute();
      });
      expect((await remove(structure.id)).status).toBe(200);
    });

    it('counts the receipts after it holds the accounts, so a payment in flight keeps the structure (409 FEE_STRUCTURE_IN_USE)', async () => {
      const structure = await added(await add());
      const account = (await accountOf(diya))!;
      const res = await requestDuringPayment(account.id, () => remove(structure.id));
      expect([res.status, res.body.code]).toEqual([409, 'FEE_STRUCTURE_IN_USE']);
      expect((await stored(structure.id)).status).toBe(1);
      expect(await accountOf(diya)).toMatchObject({ account_status: 1, paid_amount: '1000.00' });
    });

    it('refuses a teacher and a parent (403), others (404), and an ID that is not there', async () => {
      const structure = await added(await add());
      expect((await remove(structure.id, teacherToken)).status).toBe(403);
      expect((await remove(structure.id, parentToken)).status).toBe(403);
      expect((await remove(structure.id, secondAdmin.token)).status).toBe(404);
      expect((await remove(structure.id, otherOwner.token)).status).toBe(404);
      expect((await remove(missing)).status).toBe(404);
      expect((await stored(structure.id)).status).toBe(1);
    });

    it('lets a deactivation and an edit at once finish one after the other', async () => {
      const structure = await added(await add());
      const results = await Promise.all([
        remove(structure.id),
        edit(structure.id, {
          version: 1,
          categories: sentBack(structure, { Transport: { amount: '1.00' } }),
        }),
      ]);
      // Whichever ran first: the deactivation always works, and the edit works when it came first and is 404 when it came
      // after (the structure is gone). Both 200 is the edit first, then the deactivation.
      const [removed, edited] = results;
      expect(removed.status).toBe(200);
      expect([200, 404]).toContain(edited.status);
      expect((await stored(structure.id)).status).toBe(0);
    });
  });

  describe('the tables', () => {
    it('shows a parent the fees of their own child, and of no classmate, in the database', async () => {
      await added(await add());
      const diyaAccount = (await accountOf(diya))!;
      const eshanAccount = (await accountOf(eshan))!;
      await pay(diyaAccount.id, '5000.00', 'T/2026-27/000001', 1);
      await pay(eshanAccount.id, '7000.00', 'T/2026-27/000002', 2);
      const person = (
        await database.transaction(asOwner(), (tx) =>
          tx
            .selectFrom('student_guardians')
            .select('user_id')
            .where('student_id', '=', diya)
            .executeTakeFirstOrThrow(),
        )
      ).user_id!;
      const asParent = (childIds: string[]) =>
        database.transaction({ personId: person, roleCode: 5, childIds }, async (tx) => ({
          accounts: await tx.selectFrom('student_fee_accounts').select('id').execute(),
          lines: await tx
            .selectFrom('student_fee_account_lines')
            .select('fee_account_id')
            .execute(),
          instalments: await tx
            .selectFrom('student_fee_instalments')
            .select('fee_account_id')
            .execute(),
          structures: await tx.selectFrom('fee_structures').select('id').execute(),
          categories: await tx.selectFrom('fee_structure_categories').select('id').execute(),
          plan: await tx
            .selectFrom('fee_structure_instalments')
            .select('fee_structure_id')
            .execute(),
          receipts: await tx.selectFrom('fee_receipts').select('fee_account_id').execute(),
        }));
      const own = await asParent([diya]);
      expect(own.accounts.map((row) => row.id)).toEqual([diyaAccount.id]);
      expect(new Set(own.lines.map((row) => row.fee_account_id))).toEqual(
        new Set([diyaAccount.id]),
      );
      expect(own.lines).toHaveLength(2);
      expect(own.instalments).toHaveLength(3);
      expect(own.structures).toHaveLength(1);
      expect(own.categories).toHaveLength(2);
      // The plan is read through the account's instalments, not the structure's.
      expect(own.plan).toEqual([]);
      // Their own child's receipt, and not the classmate's.
      expect(own.receipts).toEqual([{ fee_account_id: diyaAccount.id }]);
      const none = await asParent([]);
      expect(none).toEqual({
        accounts: [],
        lines: [],
        instalments: [],
        structures: [],
        categories: [],
        plan: [],
        receipts: [],
      });
    });

    it('shows nothing to another Society or to an Institution outside the caller’s scope', async () => {
      await added(await add());
      const asOther = (institutionIds: string[], societyId: string) =>
        database.transaction(
          { societyId, institutionIds, roleCode: 2, personId: owner.person },
          (tx) =>
            sql<{ n: number }>`
            select (select count(*) from fee_structures)::int
              + (select count(*) from student_fee_accounts)::int
              + (select count(*) from student_fee_account_lines)::int
              + (select count(*) from student_fee_instalments)::int as n`.execute(tx),
        );
      expect((await asOther([second], societyA)).rows[0]!.n).toBe(0);
      expect((await asOther([first], societyA)).rows[0]!.n).toBeGreaterThan(0);
      const otherSociety = (
        await database.transaction(asOwner(), (tx) =>
          sql<{ id: string }>`select id from societies where id <> ${societyA} limit 1`.execute(tx),
        )
      ).rows[0]?.id;
      if (otherSociety) expect((await asOther([first], otherSociety)).rows[0]!.n).toBe(0);
    });

    it('refuses what the money rules forbid, whoever writes it', async () => {
      await added(await add());
      const account = (await accountOf(diya))!;
      // A paid amount above what is payable.
      expect(
        await refused((tx) =>
          tx
            .updateTable('student_fee_accounts')
            .set({ paid_amount: '40000.01' })
            .where('id', '=', account.id)
            .execute(),
        ),
      ).toBe('ck_student_fee_accounts_money');
      // A total that is not the base less the discounts and the concession.
      expect(
        await refused((tx) =>
          tx
            .updateTable('student_fee_accounts')
            .set({ total_payable_amount: '39999.00' })
            .where('id', '=', account.id)
            .execute(),
        ),
      ).toBe('ck_student_fee_accounts_total');
      // A concession above what the lines leave to pay.
      expect(
        await refused((tx) =>
          tx
            .updateTable('student_fee_accounts')
            .set({ additional_concession_amount: '40001.00', total_payable_amount: '-1.00' })
            .where('id', '=', account.id)
            .execute(),
        ),
      ).toBeDefined();
      // An instalment paid beyond what it asks.
      expect(
        await refused((tx) =>
          tx
            .updateTable('student_fee_instalments')
            .set({ amount_paid: '99999.00' })
            .where('fee_account_id', '=', account.id)
            .where('instalment_no', '=', 1)
            .execute(),
        ),
      ).toBe('ck_student_fee_instalments_money');
      // A discount above the amount of a category.
      expect(
        await refused((tx) =>
          tx
            .updateTable('fee_structure_categories')
            .set({ discount_amount: '99999.00' })
            .where('category_name', '=', 'Transport')
            .execute(),
        ),
      ).toBe('ck_fee_structure_categories_discount');
    });

    it('keeps the balance and the status in step with what is paid, and counts a fully paid account', async () => {
      await added(await add());
      const account = (await accountOf(diya))!;
      await database.transaction(asOwner(), (tx) =>
        tx
          .updateTable('student_fee_accounts')
          .set({ paid_amount: '10000.00' })
          .where('id', '=', account.id)
          .execute(),
      );
      expect(await accountOf(diya)).toMatchObject({
        balance_amount: '30000.00',
        payment_status: 2,
        version: 2,
      });
      await database.transaction(asOwner(), (tx) =>
        tx
          .updateTable('student_fee_accounts')
          .set({ paid_amount: '40000.00' })
          .where('id', '=', account.id)
          .execute(),
      );
      expect(await accountOf(diya)).toMatchObject({ balance_amount: '0.00', payment_status: 3 });
    });

    it('never edits a receipt, never brings a cancelled one back, and never deletes one', async () => {
      await added(await add());
      const account = (await accountOf(diya))!;
      await pay(account.id, '5000.00');
      await expect(pay(account.id, '100.00', 'T/2026-27/000001', 2)).rejects.toMatchObject({
        constraint: 'uq_fee_receipts_no',
      });
      await expect(pay(account.id, '100.00', 'T/2026-27/000002', 1)).rejects.toMatchObject({
        constraint: 'uq_fee_receipts_seq',
      });
      const change = (set: Record<string, unknown>) =>
        database.transaction(asOwner(), (tx) =>
          tx
            .updateTable('fee_receipts')
            .set(set)
            .where('fee_account_id', '=', account.id)
            .execute(),
        );
      await expect(change({ amount: '1.00' })).rejects.toMatchObject({ code: '23514' });
      await expect(change({ note: 'changed' })).rejects.toMatchObject({ code: '23514' });
      await expect(change({ paid_date: '2026-06-11' })).rejects.toMatchObject({ code: '23514' });
      // A cancel needs all three cancel columns and a status of 0.
      await expect(change({ receipt_status: 0 })).rejects.toMatchObject({
        constraint: 'ck_fee_receipts_cancel',
      });
      await change({
        receipt_status: 0,
        cancelled_at: new Date(),
        cancelled_by: owner.person,
        cancel_reason: 'Wrong student',
      });
      await expect(
        change({ receipt_status: 1, cancelled_at: null, cancelled_by: null, cancel_reason: null }),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(change({ cancel_reason: 'Another reason' })).rejects.toMatchObject({
        code: '23514',
      });
      await expect(
        database.transaction(asOwner(), (tx) =>
          tx.deleteFrom('fee_receipts').where('fee_account_id', '=', account.id).execute(),
        ),
      ).rejects.toMatchObject({ code: '42501' });
    });

    it('lets the app role delete no structure, category or account, and take away lines and instalments', async () => {
      await added(await add());
      const denied = (
        table: 'fee_structures' | 'fee_structure_categories' | 'student_fee_accounts',
      ) =>
        database
          .transaction(asOwner(), (tx) => tx.deleteFrom(table).execute())
          .then(
            () => 'deleted',
            (error: { code?: string }) => error.code,
          );
      expect(await denied('fee_structures')).toBe('42501');
      expect(await denied('fee_structure_categories')).toBe('42501');
      expect(await denied('student_fee_accounts')).toBe('42501');
      await database.transaction(asOwner(), async (tx) => {
        await tx.deleteFrom('student_fee_instalments').execute();
        await tx.deleteFrom('student_fee_account_lines').execute();
        await tx.deleteFrom('fee_structure_instalments').execute();
      });
      expect(await accountOf(diya)).toMatchObject({ lines: [], instalments: [] });
    });
  });
});
