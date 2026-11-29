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
import { SchoolKit, succeeded, type SchoolStaff } from '../support/school-kit.js';
import { signInMobile } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const missing = '0192f3b0-0000-7000-8000-00000000ffff';
const TEACHER = 4;
const parentEmail = `${Math.random().toString(36).slice(2)}@parent.test`;
const guardian = (email: string) => ({
  firstName: 'Ravi',
  relation: 1,
  phone: { countryCode: '91', number: '9845012345' },
  email,
  isPrimary: true,
  isEmergencyContact: true,
});

interface Line {
  studentEnrolmentId: string;
  isAbsent: boolean;
  obtainedMarks: number | null;
  remarks: string | null;
  createdBy: { displayName: string };
  updatedBy: { displayName: string };
  updatedAt: string;
}
interface Sheet {
  sheet: {
    id: string;
    version: number;
    sheetStatus: number;
    enteredBy: { id: string; displayName: string } | null;
    submittedAt: string | null;
    lockedAt: string | null;
  } | null;
  paper: {
    id: string;
    examId: string;
    sectionId: string;
    examDate: string;
    maxMarks: number;
    passingMarks: number;
  };
  roster: {
    studentEnrolmentId: string;
    studentId: string;
    rollNumber: string;
    firstName: string;
    lastName: string | null;
  }[];
  lines: Line[];
}

const mark = (studentEnrolmentId: string, obtainedMarks: number | null, remarks?: string) => ({
  studentEnrolmentId,
  isAbsent: obtainedMarks === null,
  obtainedMarks,
  ...(remarks === undefined ? {} : { remarks }),
});

const fieldsOf = (res: { body: { errors?: { field: string; code: string }[] } }) =>
  Object.fromEntries((res.body.errors ?? []).map((e) => [e.field, e.code]));

describe('EXM-11 and EXM-12 marks sheets (API design 10.14)', () => {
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
  let anna: SchoolStaff;
  let annaToken: string;
  let benToken: string;
  let parentToken: string;
  let devToken: string;
  let paperId: string;
  let sectionB: string;
  let strangerEnrolment: string;
  let foreignEnrolment: string;
  let firstYear: string;
  let secondYear: string;
  let devStaffId: string;
  /** The students of the paper's section, by roll number 1, 2 and 10, and their enrolments. */
  let enrolments: { one: string; two: string; ten: string };

  const sheetPath = (id = paperId) => `/v1/exam-papers/${id}/marks-sheet`;
  const read = (token = owner.token, id = paperId) => api('get', sheetPath(id), token);
  const save = (body: object, token = owner.token, id = paperId) =>
    api('put', sheetPath(id), token, body);
  const full = () => [
    mark(enrolments.one, 40),
    mark(enrolments.two, null),
    mark(enrolments.ten, 100),
  ];
  /** The fields a malformed save is refused on, 400. */
  const bad = async (lines: unknown, extra: object = {}) => {
    const res = await save({ lines, ...extra });
    expect([res.status, res.body.code]).toEqual([400, 'VALIDATION_FAILED']);
    return fieldsOf(res);
  };
  const saved = async (body: object, token = owner.token, status = 200) =>
    succeeded(await save(body, token), status, 'marks sheet').body.data as unknown as Sheet;
  const audit = (entityId: string) =>
    readAuditRows<{
      action: string;
      institution_id: string | null;
      old_values: { lines: unknown[] } | null;
      new_values: { lines: unknown[]; sheet_status: number } | null;
    }>(ownerDb, sql`entity_id = ${entityId}`);
  /** What the lock, cancel and submit endpoints will do (Phase 6 B4 and B5), written as the Owner's session would. */
  const moveTo = (sheetId: string, changes: ReturnType<typeof sql>) =>
    database.transaction(
      { societyId: societyA, institutionIds: [first], roleCode: 2, personId: owner.person },
      (tx) => sql`update marks_sheets set ${changes} where id = ${sheetId}`.execute(tx),
    );
  const submit = (sheetId: string) =>
    moveTo(sheetId, sql`sheet_status = 2, submitted_at = now(), submitted_by = ${owner.person}`);
  const lock = (sheetId: string) =>
    moveTo(
      sheetId,
      sql`sheet_status = 3, submitted_at = now(), submitted_by = ${owner.person},
          locked_at = now(), locked_by = ${owner.person}`,
    );
  const cancel = (sheetId: string) =>
    moveTo(
      sheetId,
      sql`sheet_status = 0, cancelled_at = now(), cancelled_by = ${owner.person},
          cancel_reason = 'Entered in the wrong paper'`,
    );
  /** The time and the person of a step a raw insert has taken. */
  const stamps = () => sql`now(), ${owner.person}::uuid`;
  /** A raw write as the app role, for what the tables themselves must refuse. */
  const asApp = <T>(
    work: (tx: Parameters<Parameters<DatabaseService['transaction']>[1]>[0]) => Promise<T>,
  ) =>
    database.transaction(
      { societyId: societyA, institutionIds: [first, second], roleCode: 2, personId: owner.person },
      work,
    );
  const rawSheet = (
    columns: ReturnType<typeof sql>,
    values: ReturnType<typeof sql>,
    where: { institution?: string; year?: string; staff?: string | null } = {},
  ) =>
    asApp((tx) =>
      sql`insert into marks_sheets (society_id, institution_id, academic_year_id, exam_paper_id,
              entered_by_staff_member_id, ${columns})
            values (${societyA}, ${where.institution ?? first}, ${where.year ?? firstYear}, ${paperId},
              ${where.staff ?? null}, ${values})`.execute(tx),
    );
  const rawLine = (
    sheetId: string,
    enrolmentId: string,
    columns: ReturnType<typeof sql>,
    values: ReturnType<typeof sql>,
    institution = first,
  ) =>
    asApp((tx) =>
      sql`insert into marks_sheet_lines (marks_sheet_id, student_enrolment_id, society_id, institution_id,
              ${columns})
            values (${sheetId}, ${enrolmentId}, ${societyA}, ${institution}, ${values})`.execute(
        tx,
      ),
    );
  const storedLines = (sheetId: string) =>
    database.transaction(
      { societyId: societyA, institutionIds: [first], roleCode: 2, personId: owner.person },
      async (tx) =>
        (
          await tx
            .selectFrom('marks_sheet_lines')
            .select([
              'student_enrolment_id',
              'obtained_marks',
              'is_absent',
              'updated_by',
              'updated_at',
            ])
            .where('marks_sheet_id', '=', sheetId)
            .orderBy('student_enrolment_id')
            .execute()
        ).map((row) => ({ ...row, updated_at: row.updated_at.toISOString() })),
    );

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
    const predefinedClass = (await kit.masters(admin, 'predefined-classes')).find(
      (c) => c.code === 'C10',
    )!.id;
    const predefinedSections = await kit.masters(admin, 'predefined-sections');
    const sectionCode = (code: string) => predefinedSections.find((s) => s.code === code)!.id;
    societyA = await kit.society(admin);
    owner = await fixtures.owner(societyA);
    first = await kit.institution(owner.token, categoryId);
    second = await kit.institution(owner.token, categoryId);
    const year = await kit.year(owner.token, first);
    firstYear = year;
    secondYear = await kit.year(owner.token, second);
    firstAdmin = await fixtures.institutionAdmin(societyA, [first]);
    secondAdmin = await fixtures.institutionAdmin(societyA, [second]);
    otherOwner = await fixtures.owner(await kit.society(admin));
    const exam = (
      succeeded(
        await api('post', '/v1/exams', owner.token, {
          institutionId: first,
          name: 'Unit Test 1',
          examType: 1,
          startDate: '2026-08-10',
          endDate: '2026-08-14',
        }),
        201,
        'exam',
      ).body.data as { id: string }
    ).id;
    const classId = await kit.klass(owner.token, first, predefinedClass);
    const sectionA = await kit.section(owner.token, classId, sectionCode('A'));
    sectionB = await kit.section(owner.token, classId, sectionCode('B'));
    const maths = await kit.subject(owner.token, 'Mathematics');
    const person = (name: string, home = first) =>
      kit.staff(owner.token, home, categoryId, { firstName: name, lastName: 'Rao' });
    anna = await person('Anna');
    const ben = await person('Ben');
    const dev = await person('Dev', second);
    devStaffId = dev.id;
    for (const staff of [anna, ben, dev]) {
      succeeded(
        await api('put', `/v1/staff/${staff.id}/subjects`, owner.token, { subjectIds: [maths] }),
        200,
        'subjects',
      );
    }
    annaToken = await kit.actingAs(anna.person.email, TEACHER, societyA);
    benToken = await kit.actingAs(ben.person.email, TEACHER, societyA);
    devToken = await kit.actingAs(dev.person.email, TEACHER, societyA);
    const pupil = (sectionId: string, rollNumber: string, firstName: string, fields = {}) =>
      kit.student(
        owner.token,
        first,
        { academicYearId: year, classId, sectionId },
        {
          firstName,
          enrolment: { academicYearId: year, classId, sectionId, rollNumber },
          ...fields,
        },
      );
    const meera = await pupil(sectionA, '10', 'Meera');
    const asha = await pupil(sectionA, '1', 'Asha', { guardians: [guardian(parentEmail)] });
    const bala = await pupil(sectionA, '2', 'Bala');
    const outsider = await pupil(sectionB, '1', 'Chitra');
    parentToken = (await signInMobile(t, parentEmail)).accessToken;
    paperId = (
      succeeded(
        await api('post', `/v1/exams/${exam}/papers`, owner.token, {
          sectionId: sectionA,
          subjectId: maths,
          examDate: '2026-08-10',
          startTime: '09:00',
          endTime: '11:00',
          maxMarks: 100,
          passingMarks: 35,
          subjectTeacherStaffMemberId: anna.id,
        }),
        201,
        'paper',
      ).body.data as { id: string }
    ).id;
    const roll = (await shownAs(owner.token)).roster;
    const enrolmentOf = (name: string) =>
      roll.find((s) => s.firstName === name)!.studentEnrolmentId;
    enrolments = {
      one: enrolmentOf(asha.firstName),
      two: enrolmentOf(bala.firstName),
      ten: enrolmentOf(meera.firstName),
    };
    const secondClass = await kit.klass(owner.token, second, predefinedClass);
    const secondPupil = await kit.student(
      owner.token,
      second,
      {
        academicYearId: secondYear,
        classId: secondClass,
        sectionId: await kit.section(owner.token, secondClass, sectionCode('A')),
      },
      {},
    );
    foreignEnrolment = (
      await database.transaction(
        { societyId: societyA, institutionIds: [second], roleCode: 2, personId: owner.person },
        (tx) =>
          tx
            .selectFrom('student_enrolments')
            .select('id')
            .where('student_id', '=', secondPupil.id)
            .executeTakeFirstOrThrow(),
      )
    ).id;
    strangerEnrolment = (
      await database.transaction(
        { societyId: societyA, institutionIds: [first], roleCode: 2, personId: owner.person },
        (tx) =>
          tx
            .selectFrom('student_enrolments')
            .select('id')
            .where('student_id', '=', outsider.id)
            .executeTakeFirstOrThrow(),
      )
    ).id;
  });

  /** The roll before any save, read as `token`. */
  async function shownAs(token: string): Promise<Sheet> {
    const res = await api('get', sheetPath(), token);
    return succeeded(res, 200, 'marks sheet').body.data as unknown as Sheet;
  }

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('EXM-11 read', () => {
    it('shows the paper’s scale and the roll by roll number, and no sheet before the first save', async () => {
      const unmarked = await shownAs(owner.token);
      expect(unmarked.sheet).toBeNull();
      expect(unmarked.lines).toEqual([]);
      expect(unmarked.paper).toMatchObject({
        id: paperId,
        examDate: '2026-08-10',
        maxMarks: 100,
        passingMarks: 35,
      });
      expect(unmarked.roster.map((s) => [s.rollNumber, s.firstName])).toEqual([
        ['1', 'Asha'],
        ['2', 'Bala'],
        ['10', 'Meera'],
      ]);
    });

    it('shows the same to the paper’s teacher and to an Admin of the Institution', async () => {
      expect((await shownAs(annaToken)).roster).toHaveLength(3);
      expect((await shownAs(firstAdmin.token)).roster).toHaveLength(3);
    });

    it('refuses a teacher who is not the paper’s, one at another home Institution, a parent and a stranger', async () => {
      const refused = async (token: string) => (await read(token)).status;
      expect(await refused(benToken)).toBe(403);
      expect((await read(benToken)).body.code).toBe('NOT_ASSIGNED');
      expect((await read(devToken)).status).toBe(404);
      expect(await refused(secondAdmin.token)).toBe(404);
      expect(await refused(otherOwner.token)).toBe(404);
    });

    it('answers 404 for a paper that does not exist or an ID that is not one', async () => {
      expect((await read(owner.token, missing)).status).toBe(404);
      expect((await read(owner.token, 'nope')).status).toBe(404);
    });
  });

  describe('EXM-12 save', () => {
    it('creates the Draft on the first save as the teacher, with who entered it and each mark', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      expect(draft.sheet).toMatchObject({
        version: 1,
        sheetStatus: 1,
        enteredBy: { id: anna.id, displayName: 'Anna Rao' },
        submittedAt: null,
        lockedAt: null,
      });
      expect(
        draft.lines.map((l) => [l.studentEnrolmentId, l.obtainedMarks, l.isAbsent]).toSorted(),
      ).toEqual(
        [
          [enrolments.one, 40, false],
          [enrolments.two, null, true],
          [enrolments.ten, 100, false],
        ].toSorted(),
      );
      expect(draft.lines[0]!.createdBy.displayName).toContain('Anna');
      expect(await shownAs(owner.token)).toMatchObject({
        sheet: { id: draft.sheet!.id, version: 1 },
      });
      const [entry] = await audit(draft.sheet!.id);
      expect(entry).toMatchObject({ action: 'marks_sheet.created', institution_id: first });
      expect(entry!.new_values!.lines).toHaveLength(3);
    });

    it('lets an Owner and an Admin save, and leaves who entered it empty when they are not staff', async () => {
      const byOwner = await saved(
        { lines: [mark(enrolments.one, 5.25, 'checked')] },
        owner.token,
        201,
      );
      expect(byOwner.sheet!.enteredBy).toBeNull();
      expect(byOwner.lines[0]).toMatchObject({ obtainedMarks: 5.25, remarks: 'checked' });
      const byAdmin = await saved(
        { version: 1, lines: [mark(enrolments.one, 6)] },
        firstAdmin.token,
      );
      expect(byAdmin.sheet).toMatchObject({ version: 2, sheetStatus: 1 });
    });

    it('replaces the lines as a set, keeping the stamps of the lines it did not change', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const before = await storedLines(draft.sheet!.id);
      const after = await saved(
        { version: 1, lines: [mark(enrolments.one, 40), mark(enrolments.two, 12)] },
        firstAdmin.token,
      );
      expect(after.sheet!.version).toBe(2);
      expect(after.lines.map((l) => [l.studentEnrolmentId, l.obtainedMarks]).toSorted()).toEqual(
        [
          [enrolments.one, 40],
          [enrolments.two, 12],
        ].toSorted(),
      );
      const now = await storedLines(draft.sheet!.id);
      expect(now.map((l) => l.student_enrolment_id)).toEqual(
        [enrolments.one, enrolments.two].toSorted(),
      );
      const unchanged = (rows: typeof before) =>
        rows.find((l) => l.student_enrolment_id === enrolments.one);
      expect(unchanged(now)).toEqual(unchanged(before));
      const changed = now.find((l) => l.student_enrolment_id === enrolments.two)!;
      expect(changed).toMatchObject({ obtained_marks: '12.00', is_absent: false });
      expect(changed.updated_by).toBe(firstAdmin.person);
      const entries = await audit(draft.sheet!.id);
      expect(entries.map((e) => e.action)).toEqual(['marks_sheet.created', 'marks_sheet.updated']);
      expect(entries[1]!.old_values!.lines).toHaveLength(3);
      expect(entries[1]!.new_values!.lines).toHaveLength(2);
    });

    it('writes nothing for a save that changes nothing, whatever the order of the lines', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const again = await saved({ version: 1, lines: full().toReversed() }, annaToken);
      expect(again.sheet!.version).toBe(1);
      expect((await audit(draft.sheet!.id)).map((e) => e.action)).toEqual(['marks_sheet.created']);
    });

    it('keeps a Submitted sheet Submitted when its marks are corrected', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      await submit(draft.sheet!.id);
      const current = await shownAs(owner.token);
      const edited = await saved(
        {
          version: current.sheet!.version,
          lines: [mark(enrolments.one, 41), mark(enrolments.two, null), mark(enrolments.ten, 100)],
        },
        annaToken,
      );
      expect(edited.sheet).toMatchObject({ sheetStatus: 2 });
      expect(edited.sheet!.submittedAt).not.toBeNull();
      expect(edited.lines.find((l) => l.studentEnrolmentId === enrolments.one)!.obtainedMarks).toBe(
        41,
      );
    });

    it('refuses a stale version, and no version for a sheet that exists, with the current one', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      await saved({ version: 1, lines: [mark(enrolments.one, 1)] });
      const stale = await save({ version: 1, lines: full() });
      expect([stale.status, stale.body.code, stale.body.data]).toEqual([
        409,
        'VERSION_CONFLICT',
        { currentVersion: 2 },
      ]);
      const none = await save({ lines: full() });
      expect([none.status, none.body.code]).toEqual([409, 'VERSION_CONFLICT']);
      expect((await storedLines(draft.sheet!.id)).map((l) => l.obtained_marks)).toEqual(['1.00']);
    });

    it('lets one of two first saves at once win, and refuses the other', async () => {
      const results = await Promise.all([
        save({ lines: [mark(enrolments.one, 1)] }),
        save({ lines: [mark(enrolments.two, 2)] }, annaToken),
      ]);
      expect(results.map((r) => r.status).toSorted()).toEqual([201, 409]);
      expect(results.find((r) => r.status === 409)!.body.code).toBe('VERSION_CONFLICT');
    });

    it('never changes a Locked sheet, and a sheet cancelled since the client read it', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      await lock(draft.sheet!.id);
      const locked = await shownAs(owner.token);
      const refused = await save({
        version: locked.sheet!.version,
        lines: [mark(enrolments.one, 1)],
      });
      expect([refused.status, refused.body.code]).toEqual([409, 'SHEET_NOT_EDITABLE']);
      expect(await storedLines(draft.sheet!.id)).toHaveLength(3);
    });

    it('frees the paper for a new Draft once its sheet is Cancelled, which keeps its lines', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      await cancel(draft.sheet!.id);
      expect((await shownAs(owner.token)).sheet).toBeNull();
      const gone = await save({ version: 1, lines: full() });
      expect([gone.status, gone.body.code]).toEqual([409, 'SHEET_NOT_EDITABLE']);
      const fresh = await saved({ lines: [mark(enrolments.one, 7)] }, annaToken, 201);
      expect(fresh.sheet!.id).not.toBe(draft.sheet!.id);
      expect(await storedLines(draft.sheet!.id)).toHaveLength(3);
    });

    it('refuses marks above the paper’s maximum, naming the line, and takes the maximum itself', async () => {
      const over = await save({ lines: [mark(enrolments.one, 100), mark(enrolments.two, 100.5)] });
      expect([over.status, over.body.code]).toEqual([422, 'MARKS_ABOVE_MAX']);
      expect(fieldsOf(over)).toEqual({ 'lines[1].obtainedMarks': 'MARKS_ABOVE_MAX' });
      await saved({ lines: [mark(enrolments.one, 100)] }, owner.token, 201);
    });

    it('takes full marks on a paper marked out of 1,000, and nothing above it', async () => {
      succeeded(
        await api('patch', `/v1/exam-papers/${paperId}`, owner.token, {
          version: 1,
          maxMarks: 1000,
          passingMarks: 350,
        }),
        200,
        'paper',
      );
      const full1000 = await saved({ lines: [mark(enrolments.one, 1000)] }, owner.token, 201);
      expect(full1000.lines[0]!.obtainedMarks).toBe(1000);
      expect(Object.keys(await bad([mark(enrolments.one, 1000.01)]))).toEqual([
        'lines[0].obtainedMarks',
      ]);
    });

    it('refuses a student who is not on the paper’s roll that day', async () => {
      const res = await save({ lines: [mark(enrolments.one, 1), mark(strangerEnrolment, 2)] });
      expect([res.status, res.body.code]).toEqual([422, 'STUDENT_NOT_IN_SECTION']);
      expect(fieldsOf(res)).toEqual({ 'lines[1].studentEnrolmentId': 'STUDENT_NOT_IN_SECTION' });
      const unknown = await save({ lines: [mark(missing, 2)] });
      expect([unknown.status, unknown.body.code]).toEqual([422, 'STUDENT_NOT_IN_SECTION']);
    });

    it('refuses a malformed body with the field and code of each problem', async () => {
      expect(await bad([mark(enrolments.one, 1), mark(enrolments.one, 2)])).toEqual({
        'lines[1].studentEnrolmentId': 'DUPLICATE',
      });
      expect(
        await bad([{ studentEnrolmentId: enrolments.one, isAbsent: true, obtainedMarks: 3 }]),
      ).toEqual({ 'lines[0].obtainedMarks': 'INVALID_VALUE' });
      expect(
        await bad([{ studentEnrolmentId: enrolments.one, isAbsent: false, obtainedMarks: null }]),
      ).toEqual({ 'lines[0].obtainedMarks': 'INVALID_VALUE' });
      expect(Object.keys(await bad([mark(enrolments.one, 1.234)]))).toEqual([
        'lines[0].obtainedMarks',
      ]);
      expect(Object.keys(await bad([mark(enrolments.one, -1)]))).toEqual([
        'lines[0].obtainedMarks',
      ]);
      expect(Object.keys(await bad([]))).toEqual(['lines']);
      expect(Object.keys(await bad('all'))).toEqual(['lines']);
      expect(Object.keys(await bad([mark(enrolments.one, 1)], { version: '1' }))).toEqual([
        'version',
      ]);
    });

    it('refuses a teacher who is not the paper’s, one of another Institution, a parent and strangers', async () => {
      for (const [token, status, code] of [
        [benToken, 403, 'NOT_ASSIGNED'],
        [devToken, 404, 'NOT_FOUND'],
        [secondAdmin.token, 404, 'NOT_FOUND'],
        [otherOwner.token, 404, 'NOT_FOUND'],
      ] as const) {
        const res = await save({ lines: full() }, token);
        expect([res.status, res.body.code]).toEqual([status, code]);
      }
      expect((await shownAs(owner.token)).sheet).toBeNull();
    });

    it('answers 404 once the paper is removed', async () => {
      succeeded(await api('delete', `/v1/exam-papers/${paperId}`, owner.token), 200, 'paper');
      expect((await save({ lines: full() })).status).toBe(404);
      expect((await read()).status).toBe(404);
    });

    it('is not reachable by a parent', async () => {
      expect((await read(parentToken)).status).toBe(403);
      expect((await save({ lines: full() }, parentToken)).status).toBe(403);
    });
  });

  describe('the tables', () => {
    it.each([
      ['a status that is not one', sql`sheet_status`, sql`5`, /ck_marks_sheets_status/],
      ['a Submitted sheet with no stamp', sql`sheet_status`, sql`2`, /ck_marks_sheets_submitted/],
      [
        'a Locked sheet with no verifier',
        sql`sheet_status, submitted_at, submitted_by`,
        () => sql`3, ${stamps()}`,
        /ck_marks_sheets_locked/,
      ],
      [
        'a Draft with a verifier',
        sql`sheet_status, locked_at, locked_by`,
        () => sql`1, ${stamps()}`,
        /ck_marks_sheets_locked/,
      ],
      ['a Cancelled sheet with no stamp', sql`sheet_status`, sql`0`, /ck_marks_sheets_cancelled/],
      [
        'a Cancelled sheet with a blank reason',
        sql`sheet_status, cancelled_at, cancelled_by, cancel_reason`,
        () => sql`0, ${stamps()}, '  '`,
        /ck_marks_sheets_reason/,
      ],
      [
        'a submission with no author',
        sql`sheet_status, submitted_at`,
        sql`1, now()`,
        /ck_marks_sheets_submitted/,
      ],
    ])('refuses %s', async (_label, columns, values, constraint) => {
      await expect(
        rawSheet(columns, typeof values === 'function' ? values() : values),
      ).rejects.toThrow(constraint);
    });

    it('refuses a paper of another year or Institution, and a person entering it from another Institution', async () => {
      const draft = sql`1`;
      await expect(rawSheet(sql`sheet_status`, draft, { year: secondYear })).rejects.toThrow(
        /fk_marks_sheets_paper/,
      );
      await expect(rawSheet(sql`sheet_status`, draft, { institution: second })).rejects.toThrow(
        /fk_marks_sheets_paper/,
      );
      await expect(rawSheet(sql`sheet_status`, draft, { staff: devStaffId })).rejects.toThrow(
        /fk_marks_sheets_entered_by/,
      );
    });

    it('allows one live sheet for a paper, and a new one once it is Cancelled', async () => {
      const draft = await saved({ lines: full() }, owner.token, 201);
      await expect(rawSheet(sql`sheet_status`, sql`1`)).rejects.toMatchObject({
        code: '23505',
        constraint: 'uq_marks_sheets_active_paper',
      });
      await cancel(draft.sheet!.id);
      await expect(rawSheet(sql`sheet_status`, sql`1`)).resolves.toBeDefined();
    });

    it('has no DELETE right on sheets for the app role', async () => {
      const draft = await saved({ lines: full() }, owner.token, 201);
      await expect(
        asApp((tx) => sql`delete from marks_sheets where id = ${draft.sheet!.id}`.execute(tx)),
      ).rejects.toThrow(/permission denied/);
    });

    it.each([
      [
        'negative marks',
        sql`obtained_marks, is_absent`,
        sql`-1, false`,
        /ck_marks_sheet_lines_marks/,
      ],
      [
        'an absent student with marks',
        sql`obtained_marks, is_absent`,
        sql`5, true`,
        /ck_marks_sheet_lines_absent/,
      ],
      [
        'a student with neither marks nor Absent',
        sql`obtained_marks, is_absent`,
        sql`null, false`,
        /ck_marks_sheet_lines_absent/,
      ],
      [
        'a blank remark',
        sql`obtained_marks, remarks`,
        sql`5, '  '`,
        /ck_marks_sheet_lines_remarks/,
      ],
    ])('refuses a line with %s', async (_label, columns, values, constraint) => {
      const draft = await saved({ lines: [mark(enrolments.one, 1)] }, owner.token, 201);
      await expect(rawLine(draft.sheet!.id, enrolments.two, columns, values)).rejects.toThrow(
        constraint,
      );
    });

    it('refuses a line of a student who is unknown or of another Institution, a sheet of another, and a student twice', async () => {
      const draft = await saved({ lines: [mark(enrolments.one, 1)] }, owner.token, 201);
      const marks = sql`obtained_marks, is_absent`;
      const five = sql`5, false`;
      for (const enrolment of [missing, foreignEnrolment]) {
        await expect(rawLine(draft.sheet!.id, enrolment, marks, five)).rejects.toThrow(
          /fk_marks_sheet_lines_enrolment/,
        );
      }
      await expect(rawLine(draft.sheet!.id, enrolments.two, marks, five, second)).rejects.toThrow(
        /fk_marks_sheet_lines_sheet/,
      );
      await expect(rawLine(draft.sheet!.id, enrolments.one, marks, five)).rejects.toMatchObject({
        code: '23505',
        constraint: 'pk_marks_sheet_lines',
      });
    });

    it('lets the app role take a line off a Draft', async () => {
      const draft = await saved({ lines: full() }, owner.token, 201);
      await asApp((tx) =>
        sql`delete from marks_sheet_lines where marks_sheet_id = ${draft.sheet!.id}
              and student_enrolment_id = ${enrolments.one}`.execute(tx),
      );
      expect(await storedLines(draft.sheet!.id)).toHaveLength(2);
    });
  });
});
