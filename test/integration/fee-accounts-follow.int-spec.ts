import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql, type RawBuilder } from 'kysely';
import request from 'supertest';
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
import {
  SchoolKit,
  succeeded,
  type SchoolStudent,
  type StudentPlace,
} from '../support/school-kit.js';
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

/**
 * Phase 7 B2 (PRD 8.5, DDD 13.1): a student's fee account follows the student. Admission opens it through the
 * structure of the section or class, a move or a class correction re-links it, cancelling the enrolment closes it, and
 * promotion opens next year's.
 */
describe('fee accounts follow students', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let admin: string;
  let owner: SignedInPerson;
  let societyId: string;
  let first: string;
  let year1: string;
  let year2: string;
  let class9: string;
  let class10: string;
  let nineA: StudentPlace;
  let nineB: StudentPlace;
  let nineC: StudentPlace;
  let tenA: StudentPlace;
  let tenAYear2: StudentPlace;

  const asOwner = () => ({
    societyId,
    institutionIds: [first],
    roleCode: 2,
    personId: owner.person,
  });
  const run = <Row>(query: RawBuilder<Row>) =>
    database.transaction(asOwner(), (tx) => query.execute(tx));
  /** Adds a structure for a place: the section's own when `section` is true, else the class's. */
  const structure = async (
    place: StudentPlace,
    section: boolean,
    amount: string,
    fields: object = {},
  ) => {
    const yearTwo = place.academicYearId === year2;
    const res = await api('post', '/v1/fee-structures', owner.token, {
      institutionId: first,
      academicYearId: place.academicYearId,
      classId: place.classId,
      applyTo: section ? 2 : 1,
      ...(section ? { sectionId: place.sectionId } : {}),
      categories: categories(['Tuition', amount]),
      instalments: yearTwo
        ? [{ instalmentNo: 1, dueDate: '2027-07-15' }]
        : [
            { instalmentNo: 1, dueDate: '2026-06-15' },
            { instalmentNo: 2, dueDate: '2026-09-15' },
          ],
      ...fields,
    });
    return succeeded(res, 201, 'fee structure').body.data as unknown as { id: string };
  };
  const admit = (at: StudentPlace, fields: object = {}) =>
    kit.student(owner.token, first, at, fields);
  const accountsOf = (studentId: string) =>
    run(
      sql<{
        id: string;
        fee_structure_id: string;
        total_payable_amount: string;
        paid_amount: string;
        account_status: number;
        academic_year_id: string;
        version: number;
      }>`select a.* from student_fee_accounts a
           join student_enrolments e on e.id = a.student_enrolment_id
          where e.student_id = ${studentId} order by a.academic_year_id`,
    ).then((result) => result.rows);
  const pay = (accountId: string, amount: string) =>
    database.transaction(asOwner(), async (tx) => {
      await tx
        .insertInto('fee_receipts')
        .values({
          society_id: societyId,
          institution_id: first,
          academic_year_id: year1,
          fee_account_id: accountId,
          receipt_no: `T/${randomUUID().slice(0, 8)}`,
          receipt_seq: Math.floor(Math.random() * 1_000_000),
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
    });
  const move = (student: SchoolStudent, sectionId: string) =>
    api('patch', `/v1/students/${student.id}/placement`, owner.token, { sectionId });
  const promote = (body: object) =>
    request(t.app.getHttpServer())
      .post('/v1/promotions')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  /**
   * Starts `work` while another transaction holds the class lock of the year, and releases the lock a moment later.
   * Answers whether `work` was still waiting when the lock was released, which it is only if it asked for the lock.
   */
  const waitsForClassLock = async (place: StudentPlace, work: () => Promise<unknown>) => {
    let pending: Promise<unknown> = Promise.resolve();
    let doneWhileHeld = false;
    await database.transaction(asOwner(), async (tx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`fees:${first}:${place.academicYearId}:${place.classId}`}, 0))`.execute(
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
  const rebilled = (accountId: string) =>
    readAuditRows<{
      old_values: Record<string, unknown> | null;
      new_values: Record<string, unknown> | null;
    }>(ownerDb, sql`entity_id = ${accountId} and action = 'fee_account.rebilled'`);
  const placementOf = async (student: SchoolStudent) =>
    (
      await run(
        sql<{ section_id: string }>`select p.section_id from student_section_placements p
          join student_enrolments e on e.id = p.student_enrolment_id
         where e.student_id = ${student.id} and p.end_date is null`,
      )
    ).rows[0]!.section_id;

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
    year1 = await kit.year(owner.token, first);
    year2 = await kit.year(owner.token, first, {
      name: '2027-2028',
      startDate: '2027-06-01',
      endDate: '2028-03-31',
    });
    class9 = await kit.klass(owner.token, first, classes.find((c) => c.code === 'C09')!.id);
    class10 = await kit.klass(owner.token, first, classes.find((c) => c.code === 'C10')!.id);
    const sectionA = await kit.section(owner.token, class9, sectionOf('A'));
    const sectionB = await kit.section(owner.token, class9, sectionOf('B'));
    const sectionC = await kit.section(owner.token, class9, sectionOf('C'));
    const tenSection = await kit.section(owner.token, class10, sectionOf('A'));
    nineA = { academicYearId: year1, classId: class9, sectionId: sectionA };
    nineB = { academicYearId: year1, classId: class9, sectionId: sectionB };
    nineC = { academicYearId: year1, classId: class9, sectionId: sectionC };
    tenA = { academicYearId: year1, classId: class10, sectionId: tenSection };
    tenAYear2 = { academicYearId: year2, classId: class10, sectionId: tenSection };
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('admission', () => {
    it('opens the account through the section’s structure, else the class’s, and none when there is none', async () => {
      const diya = await admit(nineA);
      expect(await accountsOf(diya.id)).toEqual([]);
      const classStructure = await structure(nineB, false, '40000.00');
      // The structure was added after Diya joined and billed her; a student admitted now is billed on admission.
      const sectionStructure = await structure(nineA, true, '30000.00');
      const eshan = await admit(nineA);
      const farah = await admit(nineB);
      expect(await accountsOf(diya.id)).toMatchObject([
        { fee_structure_id: sectionStructure.id, total_payable_amount: '30000.00' },
      ]);
      expect(await accountsOf(eshan.id)).toMatchObject([
        {
          fee_structure_id: sectionStructure.id,
          total_payable_amount: '30000.00',
          account_status: 1,
        },
      ]);
      expect(await accountsOf(farah.id)).toMatchObject([
        { fee_structure_id: classStructure.id, total_payable_amount: '40000.00' },
      ]);
      // A class with no structure bills nobody.
      expect(await accountsOf((await admit(tenA)).id)).toEqual([]);
    });

    it('waits for the class lock of the year, so a structure added at the same moment neither misses the student nor bills them twice', async () => {
      await structure(nineA, false, '40000.00');
      expect(await waitsForClassLock(nineA, () => admit(nineA))).toBe(true);
    });

    it('makes FEE-04 and FEE-05 wait for the class lock too, so a section structure cannot deadlock with an admission', async () => {
      await structure(nineA, false, '40000.00');
      const section = await structure(nineA, true, '30000.00');
      const stored = await run(
        sql<{ version: number }>`select version from fee_structures where id = ${section.id}`,
      );
      const edit = () =>
        api('patch', `/v1/fee-structures/${section.id}`, owner.token, {
          version: stored.rows[0]!.version,
          categories: categories(['Tuition', '31000.00']),
        });
      expect(await waitsForClassLock(nineA, edit)).toBe(true);
      expect(
        await waitsForClassLock(nineA, () =>
          api('delete', `/v1/fee-structures/${section.id}`, owner.token),
        ),
      ).toBe(true);
      expect((await api('get', `/v1/fee-structures/${section.id}`, owner.token)).status).toBe(404);
    });

    it('opens an account for a student admitted while a structure is added, never two and never none', async () => {
      const [added, admitted] = await Promise.all([
        structure(nineA, true, '30000.00'),
        admit(nineA),
      ]);
      const rows = await accountsOf(admitted.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        fee_structure_id: added.id,
        total_payable_amount: '30000.00',
      });
    });
  });

  describe('a move to another section', () => {
    it('re-links the account to the new section’s structure, or the class’s, keeps the student’s discount, and audits it', async () => {
      const classStructure = await structure(nineA, false, '40000.00');
      const sectionStructure = await structure(nineA, true, '30000.00');
      const diya = await admit(nineA);
      const [account] = await accountsOf(diya.id);
      await run(
        sql`update student_fee_account_lines set student_discount_amount = 1000.00
             where fee_account_id = ${account!.id}`,
      );
      await run(
        sql`update student_fee_accounts set category_discount_amount = 1000.00,
                   total_payable_amount = 29000.00 where id = ${account!.id}`,
      );
      expect((await move(diya, nineB.sectionId)).status).toBe(200);
      const [moved] = await accountsOf(diya.id);
      expect(moved).toMatchObject({
        id: account!.id,
        fee_structure_id: classStructure.id,
        total_payable_amount: '39000.00',
      });
      const entries = await rebilled(account!.id);
      expect(entries).toHaveLength(1);
      expect(entries[0]!.old_values).toMatchObject({ fee_structure_id: sectionStructure.id });
      expect(entries[0]!.new_values).toMatchObject({
        fee_structure_id: classStructure.id,
        total_payable_amount: '39000.00',
      });
    });

    it('leaves the account alone when both sections are billed through the same structure', async () => {
      await structure(nineA, false, '40000.00');
      const diya = await admit(nineA);
      const [before] = await accountsOf(diya.id);
      expect((await move(diya, nineB.sectionId)).status).toBe(200);
      expect(await accountsOf(diya.id)).toEqual([before]);
      expect(await rebilled(before!.id)).toEqual([]);
    });

    it('closes an account that holds no payment when the new section has no structure, and opens it again when one does', async () => {
      const sectionStructure = await structure(nineA, true, '30000.00');
      const diya = await admit(nineA);
      const [account] = await accountsOf(diya.id);
      expect((await move(diya, nineB.sectionId)).status).toBe(200);
      expect(await accountsOf(diya.id)).toMatchObject([{ id: account!.id, account_status: 0 }]);
      expect((await move(diya, nineA.sectionId)).status).toBe(200);
      expect(await accountsOf(diya.id)).toMatchObject([
        { id: account!.id, account_status: 1, fee_structure_id: sectionStructure.id },
      ]);
      expect(await rebilled(account!.id)).toHaveLength(2);
    });

    it('refuses a student who has paid when the new section has no structure (422 FEE_STRUCTURE_REQUIRED), and changes nothing', async () => {
      await structure(nineA, true, '30000.00');
      const diya = await admit(nineA);
      const [account] = await accountsOf(diya.id);
      await pay(account!.id, '5000.00');
      const res = await move(diya, nineB.sectionId);
      expect([res.status, res.body.code]).toEqual([422, 'FEE_STRUCTURE_REQUIRED']);
      expect(await placementOf(diya)).toBe(nineA.sectionId);
      expect(await accountsOf(diya.id)).toMatchObject([{ id: account!.id, account_status: 1 }]);
    });

    it('refuses a student who would be left paid more than the new structure comes to (422 WOULD_OVERPAY), and changes nothing', async () => {
      await structure(nineA, false, '10000.00');
      const sectionStructure = await structure(nineB, true, '40000.00');
      const diya = await admit(nineB);
      const [account] = await accountsOf(diya.id);
      expect(account!.fee_structure_id).toBe(sectionStructure.id);
      await pay(account!.id, '30000.00');
      const res = await move(diya, nineA.sectionId);
      expect([res.status, res.body.code]).toEqual([422, 'WOULD_OVERPAY']);
      expect(await placementOf(diya)).toBe(nineB.sectionId);
      expect(await accountsOf(diya.id)).toMatchObject([
        { fee_structure_id: sectionStructure.id, total_payable_amount: '40000.00' },
      ]);
    });

    it('waits for the class lock of the year', async () => {
      await structure(nineA, false, '40000.00');
      const diya = await admit(nineA);
      expect(await waitsForClassLock(nineA, () => move(diya, nineB.sectionId))).toBe(true);
    });

    it('does not touch the account for a change of roll number alone', async () => {
      await structure(nineA, false, '40000.00');
      const diya = await admit(nineA);
      const [before] = await accountsOf(diya.id);
      const res = await api('patch', `/v1/students/${diya.id}/placement`, owner.token, {
        rollNumber: '77',
      });
      expect(res.status).toBe(200);
      expect(await accountsOf(diya.id)).toEqual([before]);
    });

    it('bills a student moved while a structure is added to the new section, once', async () => {
      await structure(nineA, false, '40000.00');
      const diya = await admit(nineA);
      const [moved, added] = await Promise.all([
        move(diya, nineC.sectionId),
        structure(nineC, true, '25000.00'),
      ]);
      expect(moved.status).toBe(200);
      const rows = await accountsOf(diya.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        fee_structure_id: added.id,
        total_payable_amount: '25000.00',
      });
    });
  });

  describe('a correction of the class', () => {
    it('bills the student through the structure of the new class', async () => {
      await structure(nineA, false, '40000.00');
      const tenStructure = await structure(tenA, false, '50000.00');
      const diya = await admit(nineA);
      const [account] = await accountsOf(diya.id);
      const res = await api('patch', `/v1/students/${diya.id}/class`, owner.token, {
        classId: tenA.classId,
        sectionId: tenA.sectionId,
      });
      expect(res.status).toBe(200);
      expect(await accountsOf(diya.id)).toMatchObject([
        { id: account!.id, fee_structure_id: tenStructure.id, total_payable_amount: '50000.00' },
      ]);
    });

    it('refuses a student who has paid when the new class has no structure (422 FEE_STRUCTURE_REQUIRED)', async () => {
      await structure(nineA, false, '40000.00');
      const diya = await admit(nineA);
      const [account] = await accountsOf(diya.id);
      await pay(account!.id, '1000.00');
      const res = await api('patch', `/v1/students/${diya.id}/class`, owner.token, {
        classId: tenA.classId,
        sectionId: tenA.sectionId,
      });
      expect([res.status, res.body.code]).toEqual([422, 'FEE_STRUCTURE_REQUIRED']);
      expect(await placementOf(diya)).toBe(nineA.sectionId);
    });
  });

  describe('deactivating a student', () => {
    it('closes the account of an enrolment cancelled as made by mistake, and keeps its receipts', async () => {
      await structure(nineA, false, '40000.00');
      const diya = await admit(nineA);
      const [account] = await accountsOf(diya.id);
      await pay(account!.id, '1000.00');
      succeeded(
        await api('delete', `/v1/students/${diya.id}?reason=2`, owner.token),
        200,
        'cancel the enrolment',
      );
      expect(await accountsOf(diya.id)).toMatchObject([
        { id: account!.id, account_status: 0, paid_amount: '1000.00' },
      ]);
      const receipts = await run(
        sql<{
          n: number;
        }>`select count(*)::int as n from fee_receipts where fee_account_id = ${account!.id}`,
      );
      expect(receipts.rows[0]!.n).toBe(1);
      expect(await rebilled(account!.id)).toHaveLength(1);
    });

    it('keeps the account of a student who left', async () => {
      await structure(nineA, false, '40000.00');
      const diya = await admit(nineA);
      succeeded(
        await api('delete', `/v1/students/${diya.id}?reason=1`, owner.token),
        200,
        'student leaves',
      );
      expect(await accountsOf(diya.id)).toMatchObject([{ account_status: 1 }]);
    });
  });

  describe('promotion', () => {
    it('opens next year’s account through the structure of the section they join, and keeps last year’s', async () => {
      await structure(nineA, false, '40000.00');
      const sectionStructure = await structure(tenAYear2, true, '55000.00');
      const diya = await admit(nineA);
      const eshan = await admit(nineA);
      const res = await promote({
        institutionId: first,
        fromAcademicYearId: year1,
        fromClassId: class9,
        fromSectionId: nineA.sectionId,
        toAcademicYearId: year2,
        toClassId: tenAYear2.classId,
        toSectionId: tenAYear2.sectionId,
      });
      expect(res.status).toBe(200);
      for (const student of [diya, eshan]) {
        const rows = await accountsOf(student.id);
        expect(rows).toHaveLength(2);
        const last = rows.find((row) => row.academic_year_id === year1)!;
        const next = rows.find((row) => row.academic_year_id === year2)!;
        expect(last).toMatchObject({ total_payable_amount: '40000.00', account_status: 1 });
        expect(next).toMatchObject({
          fee_structure_id: sectionStructure.id,
          total_payable_amount: '55000.00',
          paid_amount: '0.00',
        });
      }
    });

    it('opens none for a class with no structure next year, and for students who complete the final class', async () => {
      await structure(tenA, false, '50000.00');
      const diya = await admit(tenA);
      const res = await promote({
        institutionId: first,
        fromAcademicYearId: year1,
        fromClassId: class10,
        fromSectionId: tenA.sectionId,
        toAcademicYearId: null,
        toClassId: null,
        toSectionId: null,
      });
      expect(res.status).toBe(200);
      expect(await accountsOf(diya.id)).toHaveLength(1);
    });

    it('opens the account when one student is promoted on their own', async () => {
      await structure(nineA, false, '40000.00');
      const sectionStructure = await structure(tenAYear2, true, '55000.00');
      const diya = await admit(nineA);
      const res = await api('post', `/v1/students/${diya.id}/promote`, owner.token, {
        toAcademicYearId: year2,
        toClassId: tenAYear2.classId,
        toSectionId: tenAYear2.sectionId,
      });
      expect(res.status).toBe(200);
      const rows = await accountsOf(diya.id);
      expect(rows.find((row) => row.academic_year_id === year2)).toMatchObject({
        fee_structure_id: sectionStructure.id,
      });
    });
  });
});
