import { sql, Kysely, PostgresDialect } from 'kysely';
import { DatabaseService } from '../../src/platform/database/index.js';
import { JobRunner } from '../../src/platform/jobs/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { readAuditRows } from '../support/audit-rows.js';
import { readJobs } from '../support/job-rows.js';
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
    photoFileId: string | null;
  }[];
  lines: Line[];
}

const mark = (studentEnrolmentId: string, obtainedMarks: number | null, remarks?: string) => ({
  studentEnrolmentId,
  isAbsent: obtainedMarks === null,
  obtainedMarks,
  ...(remarks === undefined ? {} : { remarks }),
});

/** One paper's mark in a body of EXM-18. */
const paperMark = (examPaperId: string, obtainedMarks: number | null, remarks?: string) => ({
  examPaperId,
  isAbsent: obtainedMarks === null,
  obtainedMarks,
  ...(remarks === undefined ? {} : { remarks }),
});

const fieldsOf = (res: { body: { errors?: { field: string; code: string }[] } }) =>
  Object.fromEntries((res.body.errors ?? []).map((e) => [e.field, e.code]));

describe('Marks sheets: EXM-11 to EXM-13 and EXM-15 to EXM-18 (API design 10.14 and 10.15)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let runner: JobRunner;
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
  let ashaPhoto: string;
  let paperId: string;
  let paper2Id: string;
  let examId: string;
  let studentIds: { one: string; two: string; ten: string };
  let sectionB: string;
  let strangerEnrolment: string;
  let foreignEnrolment: string;
  let firstYear: string;
  let secondYear: string;
  let devStaffId: string;
  /** The students of the paper's section, by roll number 1, 2 and 10, and their enrolments. */
  let enrolments: { one: string; two: string; ten: string };

  const drain = async () => {
    while (await runner.runNext()) {
      // the worker drains the queue
    }
  };
  const inboxOf = async (token: string) =>
    (await api('get', '/v1/notifications?tab=1&limit=50', token)).body.data as unknown as {
      title: string;
      body: string;
      category: number;
      target: { type: number; id: string };
    }[];
  const noticeKeys = async () =>
    (await readJobs(ownerDb, societyA, 'notify')).map(
      (job) => (job.payload as { sourceKey: string }).sourceKey,
    );
  const submitIt = (sheetId: string, version: number, token = owner.token) =>
    api('post', `/v1/marks-sheets/${sheetId}/submit`, token, { version });
  const lockIt = (sheetId: string, version: number, token = owner.token) =>
    api('post', `/v1/marks-sheets/${sheetId}/lock`, token, { version });
  const cancelIt = (
    sheetId: string,
    version: number,
    reason = 'Wrong paper',
    token = owner.token,
  ) => api('post', `/v1/marks-sheets/${sheetId}/cancel`, token, { version, reason });
  const unlockIt = (
    sheetId: string,
    version: number,
    reason = 'A mark was entered against the wrong student',
    token = owner.token,
  ) => api('post', `/v1/marks-sheets/${sheetId}/unlock`, token, { version, reason });
  const studentMarks = (studentId: string, marks: object[], token = owner.token, exam = examId) =>
    api('put', `/v1/exams/${exam}/students/${studentId}/marks`, token, { marks });
  const list = (query: string, token = owner.token) =>
    api('get', `/v1/marks-sheets?${query}`, token);
  const one = (sheetId: string, token = owner.token) =>
    api('get', `/v1/marks-sheets/${sheetId}`, token);
  const sheets = async (query: string, token = owner.token) =>
    succeeded(await list(query, token), 200, 'marks sheets').body.data as unknown as {
      id: string;
      sheetStatus: number;
      exam: { id: string; name: string };
      paper: {
        id: string;
        subject: { name: string };
        sectionName: string;
        className: string;
        maxMarks: number;
      };
      enteredBy: { displayName: string } | null;
      submittedBy: { displayName: string } | null;
      studentCount: number;
      absentCount: number;
    }[];
  const edit = (fields: object, version = 1) =>
    api('patch', `/v1/exam-papers/${paperId}`, owner.token, { version, ...fields });
  const remove = () => api('delete', `/v1/exam-papers/${paperId}`, owner.token);
  /** A new maximum and a new day, which a paper with a live sheet refuses. */
  const refuse = async () => {
    for (const fields of [{ maxMarks: 90 }, { examDate: '2026-08-11' }]) {
      const res = await edit(fields);
      expect([res.status, res.body.code]).toEqual([409, 'PAPER_HAS_MARKS']);
    }
  };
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
    runner = t.app.get(JobRunner);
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
    examId = exam;
    const classId = await kit.klass(owner.token, first, predefinedClass);
    const sectionA = await kit.section(owner.token, classId, sectionCode('A'));
    sectionB = await kit.section(owner.token, classId, sectionCode('B'));
    const maths = await kit.subject(owner.token, 'Mathematics');
    const science = await kit.subject(owner.token, 'Science');
    const person = (name: string, home = first) =>
      kit.staff(owner.token, home, categoryId, { firstName: name, lastName: 'Rao' });
    anna = await person('Anna');
    const ben = await person('Ben');
    const dev = await person('Dev', second);
    devStaffId = dev.id;
    for (const staff of [anna, ben, dev]) {
      succeeded(
        await api('put', `/v1/staff/${staff.id}/subjects`, owner.token, {
          subjectIds: staff === ben ? [maths, science] : [maths],
        }),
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
    ashaPhoto = await kit.readyFile(owner.token, first, { purpose: 3 }, true);
    const asha = await pupil(sectionA, '1', 'Asha', {
      photoFileId: ashaPhoto,
      guardians: [guardian(parentEmail)],
    });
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
    paper2Id = (
      succeeded(
        await api('post', `/v1/exams/${exam}/papers`, owner.token, {
          sectionId: sectionA,
          subjectId: science,
          examDate: '2026-08-11',
          startTime: '09:00',
          endTime: '11:00',
          maxMarks: 50,
          passingMarks: 20,
          subjectTeacherStaffMemberId: ben.id,
        }),
        201,
        'second paper',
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
    const studentOf = (name: string) => roll.find((s) => s.firstName === name)!.studentId;
    studentIds = {
      one: studentOf(asha.firstName),
      two: studentOf(bala.firstName),
      ten: studentOf(meera.firstName),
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
      expect(unmarked.roster.map((s) => s.photoFileId)).toEqual([ashaPhoto, null, null]);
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

    it('refuses a correction of a Submitted sheet that leaves a student out, 422, and accepts the same correction with every student', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      succeeded(await submitIt(draft.sheet!.id, 1, annaToken), 200, 'submit');
      const res = await save({ version: 2, lines: [mark(enrolments.one, 41)] }, annaToken);
      expect([res.status, res.body.code, res.body.data]).toEqual([
        422,
        'MARKS_INCOMPLETE',
        { missing: 2 },
      ]);
      expect(await storedLines(draft.sheet!.id)).toHaveLength(3);
      expect((await shownAs(owner.token)).sheet).toMatchObject({ version: 2, sheetStatus: 2 });
      const kept = await saved(
        {
          version: 2,
          lines: [mark(enrolments.one, 41), mark(enrolments.two, null), mark(enrolments.ten, 100)],
        },
        annaToken,
      );
      expect(kept.sheet).toMatchObject({ version: 3, sheetStatus: 2 });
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

  describe('EXM-13 submit', () => {
    it('submits a complete Draft as the paper’s teacher, audits it and tells the Owner and the Admins but not the teacher', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const res = await submitIt(draft.sheet!.id, 1, annaToken);
      const done = succeeded(res, 200, 'submit').body.data as unknown as Sheet;
      expect(done.sheet).toMatchObject({ id: draft.sheet!.id, version: 2, sheetStatus: 2 });
      expect(done.sheet!.submittedAt).not.toBeNull();
      expect(done.sheet).toMatchObject({ submittedBy: { displayName: 'Anna Rao' } });
      expect(done.lines).toHaveLength(3);
      const entries = await audit(draft.sheet!.id);
      expect(entries.at(-1)).toMatchObject({
        action: 'marks_sheet.submitted',
        institution_id: first,
        old_values: expect.objectContaining({ sheet_status: 1 }),
        new_values: expect.objectContaining({ sheet_status: 2 }),
      });
      expect(await noticeKeys()).toContain(`marks-submitted:${draft.sheet!.id}`);
      await drain();
      const told = {
        title: 'Marks submitted',
        body: 'Unit Test 1: the Mathematics marks of 10th A were submitted for checking.',
        category: 7,
        target: expect.objectContaining({ type: 9, id: draft.sheet!.id }),
      };
      expect(await inboxOf(owner.token)).toEqual([expect.objectContaining(told)]);
      expect(await inboxOf(firstAdmin.token)).toEqual([expect.objectContaining(told)]);
      expect(await inboxOf(annaToken)).toEqual([]);
      expect(await inboxOf(secondAdmin.token)).toEqual([]);
    });

    it('does not tell the admin who submitted it, but tells the others', async () => {
      const draft = await saved({ lines: full() }, owner.token, 201);
      succeeded(await submitIt(draft.sheet!.id, 1, firstAdmin.token), 200, 'submit');
      await drain();
      expect(await inboxOf(firstAdmin.token)).toEqual([]);
      expect(await inboxOf(owner.token)).toEqual([
        expect.objectContaining({ title: 'Marks submitted' }),
      ]);
    });

    it('is 422 MARKS_INCOMPLETE with how many students have no line, and changes nothing', async () => {
      const draft = await saved({ lines: [mark(enrolments.one, 40)] }, annaToken, 201);
      const res = await submitIt(draft.sheet!.id, 1);
      expect([res.status, res.body.code]).toEqual([422, 'MARKS_INCOMPLETE']);
      expect(res.body.data).toEqual({ missing: 2 });
      expect((await shownAs(owner.token)).sheet).toMatchObject({ version: 1, sheetStatus: 1 });
      expect(await noticeKeys()).toEqual([]);
      await saved(
        {
          version: 1,
          lines: [mark(enrolments.one, 40), mark(enrolments.two, 1), mark(enrolments.ten, 2)],
        },
        annaToken,
      );
      succeeded(await submitIt(draft.sheet!.id, 2), 200, 'submit');
    });

    it('is 409 for a stale version and for a sheet already Submitted or Locked', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      const stale = await submitIt(id, 7);
      expect([stale.status, stale.body.code]).toEqual([409, 'VERSION_CONFLICT']);
      expect(stale.body.data).toEqual({ currentVersion: 1 });
      succeeded(await submitIt(id, 1), 200, 'submit');
      const again = await submitIt(id, 2);
      expect([again.status, again.body.code]).toEqual([409, 'INVALID_STATE']);
      await lock(id);
      expect((await submitIt(id, 3)).body.code).toBe('INVALID_STATE');
    });

    it('is 409 INVALID_STATE for a Cancelled sheet', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      await cancel(draft.sheet!.id);
      expect((await submitIt(draft.sheet!.id, 2)).body.code).toBe('INVALID_STATE');
    });

    it('refuses a teacher who is not the paper’s, one of another Institution, a parent and a stranger', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      const refused = async (token: string) => {
        const res = await submitIt(id, 1, token);
        return [res.status, res.body.code];
      };
      expect(await refused(benToken)).toEqual([403, 'NOT_ASSIGNED']);
      expect((await refused(devToken))[0]).toBe(404);
      expect((await refused(secondAdmin.token))[0]).toBe(404);
      expect((await refused(otherOwner.token))[0]).toBe(404);
      expect((await refused(parentToken))[0]).toBe(403);
      expect((await shownAs(owner.token)).sheet).toMatchObject({ sheetStatus: 1 });
    });

    it('is 404 for a sheet that is not there and for an ID that is not one', async () => {
      expect((await submitIt(missing, 1)).status).toBe(404);
      expect(
        (await api('post', '/v1/marks-sheets/nope/submit', owner.token, { version: 1 })).status,
      ).toBe(404);
    });

    it('refuses a body with no version or a bad one', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      for (const body of [{}, { version: '1' }, { version: 0 }]) {
        const res = await api(
          'post',
          `/v1/marks-sheets/${draft.sheet!.id}/submit`,
          owner.token,
          body,
        );
        expect([res.status, res.body.code]).toEqual([400, 'VALIDATION_FAILED']);
      }
    });

    it('tells the admins each time a teacher corrects a Submitted sheet, and not for a Draft or a save that changes nothing', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      await saved(
        {
          version: 1,
          lines: [mark(enrolments.one, 41), mark(enrolments.two, null), mark(enrolments.ten, 100)],
        },
        annaToken,
      );
      expect(await noticeKeys()).toEqual([]);
      succeeded(await submitIt(id, 2, annaToken), 200, 'submit');
      const corrected = await saved(
        {
          version: 3,
          lines: [mark(enrolments.one, 42), mark(enrolments.two, null), mark(enrolments.ten, 100)],
        },
        annaToken,
      );
      expect(corrected.sheet).toMatchObject({ version: 4, sheetStatus: 2 });
      await saved(
        {
          version: 4,
          lines: [mark(enrolments.one, 42), mark(enrolments.two, null), mark(enrolments.ten, 100)],
        },
        annaToken,
      );
      expect((await noticeKeys()).toSorted()).toEqual(
        [`marks-submitted:${id}`, `marks-changed:${id}:v4`].toSorted(),
      );
      await drain();
      expect((await inboxOf(owner.token)).map((n) => n.title).toSorted()).toEqual([
        'Marks changed',
        'Marks submitted',
      ]);
      expect(await inboxOf(annaToken)).toEqual([]);
    });
  });

  describe('EXM-17 list', () => {
    it('lists the Submitted sheets "to verify" by default, with the paper, who entered it and the counts', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      expect(await sheets(`institutionId=${first}`)).toEqual([]);
      succeeded(
        await api('post', `/v1/marks-sheets/${draft.sheet!.id}/submit`, annaToken, { version: 1 }),
        200,
        'submit',
      );
      expect(await sheets(`institutionId=${first}`)).toMatchObject([
        {
          id: draft.sheet!.id,
          sheetStatus: 2,
          exam: { name: 'Unit Test 1' },
          paper: {
            id: paperId,
            subject: { name: 'Mathematics' },
            className: '10th',
            sectionName: 'A',
            maxMarks: 100,
          },
          enteredBy: { displayName: 'Anna Rao' },
          submittedBy: { displayName: 'Anna Rao' },
          studentCount: 3,
          absentCount: 1,
        },
      ]);
    });

    it('lists by state, year and exam, and not a Cancelled sheet or one of a removed paper', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      expect((await sheets(`institutionId=${first}&status=1`)).map((s) => s.id)).toEqual([id]);
      expect(await sheets(`institutionId=${first}&status=3`)).toEqual([]);
      expect(
        (await sheets(`institutionId=${first}&status=1&academicYearId=${firstYear}`)).map(
          (s) => s.id,
        ),
      ).toEqual([id]);
      const exam = (await sheets(`institutionId=${first}&status=1`))[0]!.exam.id;
      expect(
        (await sheets(`institutionId=${first}&status=1&examId=${exam}`)).map((s) => s.id),
      ).toEqual([id]);
      expect(await sheets(`institutionId=${first}&status=1&examId=${missing}`)).toEqual([]);
      await lock(id);
      expect((await sheets(`institutionId=${first}&status=3`)).map((s) => s.id)).toEqual([id]);
    });

    it('does not list a Cancelled sheet', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      await cancel(draft.sheet!.id);
      for (const status of [1, 2, 3]) {
        expect(await sheets(`institutionId=${first}&status=${status}`)).toEqual([]);
      }
    });

    it('is open to an Owner and to an Admin of the Institution, and to no one else', async () => {
      const query = `institutionId=${first}`;
      expect((await list(query, firstAdmin.token)).status).toBe(200);
      expect((await list(query, annaToken)).status).toBe(403);
      expect((await list(query, parentToken)).status).toBe(403);
      expect((await list(query, secondAdmin.token)).status).toBe(404);
      expect((await list(query, otherOwner.token)).status).toBe(404);
    });

    it('refuses a missing or bad Institution, state, year and exam', async () => {
      expect((await list('')).body.code).toBe('VALIDATION_FAILED');
      for (const wrong of [
        'status=0',
        'status=4',
        'status=x',
        'examId=nope',
        'academicYearId=nope',
      ]) {
        expect([wrong, (await list(`institutionId=${first}&${wrong}`)).status]).toEqual([
          wrong,
          400,
        ]);
      }
      expect((await list(`institutionId=${first}&academicYearId=${missing}`)).status).toBe(404);
      expect((await list(`institutionId=${first}&academicYearId=${secondYear}`)).status).toBe(404);
    });
  });

  describe('EXM-25 one sheet', () => {
    it('shows a sheet by its ID in any state, a Cancelled one too, as a list shows it', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      const shown = succeeded(await one(id), 200, 'sheet').body.data as unknown as {
        id: string;
        sheetStatus: number;
        paper: { id: string; subject: { name: string } };
        studentCount: number;
      };
      expect([shown.id, shown.sheetStatus, shown.paper.id, shown.paper.subject.name]).toEqual([
        id,
        1,
        paperId,
        'Mathematics',
      ]);
      expect(shown.studentCount).toBe(3);
      await lock(id);
      expect(
        (succeeded(await one(id), 200, 'locked').body.data as unknown as { sheetStatus: number })
          .sheetStatus,
      ).toBe(3);
    });

    it('still shows a sheet cancelled since, so a notice about it opens', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      await cancel(draft.sheet!.id);
      expect(
        (
          succeeded(await one(draft.sheet!.id), 200, 'cancelled').body.data as unknown as {
            sheetStatus: number;
          }
        ).sheetStatus,
      ).toBe(0);
    });

    it('is open to an Owner and to an Admin of the Institution, and to no one else', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      expect((await one(id, firstAdmin.token)).status).toBe(200);
      expect((await one(id, annaToken)).status).toBe(403);
      expect((await one(id, parentToken)).status).toBe(403);
      expect((await one(id, secondAdmin.token)).status).toBe(404);
      expect((await one(id, otherOwner.token)).status).toBe(404);
      expect((await one(missing)).status).toBe(404);
      expect((await one('nope')).status).toBe(404);
    });
  });

  describe('EXM-15 lock', () => {
    it('locks a Submitted sheet, “Verified By” the admin, audits it, and then nothing changes the marks', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      succeeded(await submitIt(id, 1, annaToken), 200, 'submit');
      const done = succeeded(await lockIt(id, 2, firstAdmin.token), 200, 'lock').body
        .data as unknown as Sheet & { sheet: { lockedBy: { id: string } } };
      expect(done.sheet).toMatchObject({ version: 3, sheetStatus: 3 });
      expect(done.sheet!.lockedAt).not.toBeNull();
      expect(done.sheet.lockedBy.id).toBe(firstAdmin.person);
      expect(done.sheet).toMatchObject({ submittedBy: { displayName: 'Anna Rao' } });
      expect((await audit(id)).at(-1)).toMatchObject({
        action: 'marks_sheet.locked',
        institution_id: first,
        old_values: expect.objectContaining({ sheet_status: 2 }),
        new_values: expect.objectContaining({ sheet_status: 3 }),
      });
      const refusedEdit = await save({ version: 3, lines: [mark(enrolments.one, 1)] }, annaToken);
      expect([refusedEdit.status, refusedEdit.body.code]).toEqual([409, 'SHEET_NOT_EDITABLE']);
      expect((await shownAs(owner.token)).sheet).toMatchObject({ sheetStatus: 3 });
    });

    it('refuses to lock a sheet that is no longer complete, 422, and locks it once it is', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      succeeded(await submitIt(id, 1, annaToken), 200, 'submit');
      await asApp((tx) =>
        sql`delete from marks_sheet_lines where marks_sheet_id = ${id}
              and student_enrolment_id = ${enrolments.two}`.execute(tx),
      );
      const short = await lockIt(id, 2);
      expect([short.status, short.body.code, short.body.data]).toEqual([
        422,
        'MARKS_INCOMPLETE',
        { missing: 1 },
      ]);
      expect((await shownAs(owner.token)).sheet).toMatchObject({ version: 2, sheetStatus: 2 });
      await saved({ version: 2, lines: full() }, annaToken);
      succeeded(await lockIt(id, 3), 200, 'lock');
    });

    it('is 409 for a stale version, a Draft, and a sheet already Locked, each changing nothing', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      const notYet = await lockIt(id, 1);
      expect([notYet.status, notYet.body.code]).toEqual([409, 'INVALID_STATE']);
      succeeded(await submitIt(id, 1, annaToken), 200, 'submit');
      const stale = await lockIt(id, 1);
      expect([stale.status, stale.body.code, stale.body.data]).toEqual([
        409,
        'VERSION_CONFLICT',
        { currentVersion: 2 },
      ]);
      succeeded(await lockIt(id, 2), 200, 'lock');
      const again = await lockIt(id, 3);
      expect([again.status, again.body.code]).toEqual([409, 'INVALID_STATE']);
      expect((await shownAs(owner.token)).sheet).toMatchObject({ version: 3, sheetStatus: 3 });
    });

    it('lets one of two locks at once win', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      succeeded(await submitIt(id, 1, annaToken), 200, 'submit');
      const results = await Promise.all([lockIt(id, 2), lockIt(id, 2, firstAdmin.token)]);
      expect(results.map((r) => r.status).toSorted()).toEqual([200, 409]);
    });

    it('is for an Owner or an Admin of the Institution only', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      succeeded(await submitIt(id, 1, annaToken), 200, 'submit');
      expect((await lockIt(id, 2, annaToken)).status).toBe(403);
      expect((await lockIt(id, 2, parentToken)).status).toBe(403);
      expect((await lockIt(id, 2, secondAdmin.token)).status).toBe(404);
      expect((await lockIt(id, 2, otherOwner.token)).status).toBe(404);
      expect((await lockIt(missing, 2)).status).toBe(404);
      expect(
        (await api('post', '/v1/marks-sheets/nope/lock', owner.token, { version: 2 })).status,
      ).toBe(404);
      const noVersion = await api('post', `/v1/marks-sheets/${id}/lock`, owner.token, {});
      expect([noVersion.status, noVersion.body.code]).toEqual([400, 'VALIDATION_FAILED']);
      expect((await shownAs(owner.token)).sheet).toMatchObject({ sheetStatus: 2 });
    });
  });

  describe('EXM-16 cancel', () => {
    it('cancels a Draft with the reason, keeps its lines, and frees the paper for a new Draft', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      const done = succeeded(await cancelIt(id, 1, 'Entered on the wrong paper'), 200, 'cancel')
        .body.data as unknown as Sheet & {
        sheet: { cancelReason: string; cancelledBy: { id: string }; cancelledAt: string };
      };
      expect(done.sheet).toMatchObject({
        version: 2,
        sheetStatus: 0,
        cancelReason: 'Entered on the wrong paper',
        cancelledBy: { id: owner.person },
      });
      expect(done.lines).toHaveLength(3);
      expect((await audit(id)).at(-1)).toMatchObject({
        action: 'marks_sheet.cancelled',
        institution_id: first,
        old_values: expect.objectContaining({ sheet_status: 1 }),
        new_values: expect.objectContaining({
          sheet_status: 0,
          cancel_reason: 'Entered on the wrong paper',
        }),
      });
      expect(await storedLines(id)).toHaveLength(3);
      expect((await shownAs(owner.token)).sheet).toBeNull();
      expect(await sheets(`institutionId=${first}&status=1`)).toEqual([]);
      const fresh = await saved({ lines: [mark(enrolments.one, 9)] }, annaToken, 201);
      expect(fresh.sheet!.id).not.toBe(id);
      expect(await storedLines(id)).toHaveLength(3);
    });

    it('cancels a Submitted sheet, and then it is no longer “to verify”', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      succeeded(await submitIt(id, 1, annaToken), 200, 'submit');
      expect((await sheets(`institutionId=${first}`)).map((s) => s.id)).toEqual([id]);
      succeeded(await cancelIt(id, 2, 'Re-marked', firstAdmin.token), 200, 'cancel');
      expect(await sheets(`institutionId=${first}`)).toEqual([]);
      expect((await save({ version: 3, lines: full() }, annaToken)).body.code).toBe(
        'SHEET_NOT_EDITABLE',
      );
    });

    it('is 409 for a stale version, a Locked sheet and one already Cancelled', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      const stale = await cancelIt(id, 7);
      expect([stale.status, stale.body.code]).toEqual([409, 'VERSION_CONFLICT']);
      succeeded(await submitIt(id, 1, annaToken), 200, 'submit');
      succeeded(await lockIt(id, 2), 200, 'lock');
      const locked = await cancelIt(id, 3);
      expect([locked.status, locked.body.code]).toEqual([409, 'INVALID_STATE']);
      expect((await shownAs(owner.token)).sheet).toMatchObject({ sheetStatus: 3 });
    });

    it('refuses a second cancel', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      succeeded(await cancelIt(draft.sheet!.id, 1), 200, 'cancel');
      const again = await cancelIt(draft.sheet!.id, 2);
      expect([again.status, again.body.code]).toEqual([409, 'INVALID_STATE']);
    });

    it('needs a reason of 1 to 500 characters that is not only spaces', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      for (const body of [
        { version: 1 },
        { version: 1, reason: '' },
        { version: 1, reason: '   ' },
        { version: 1, reason: 'x'.repeat(501) },
        { reason: 'Wrong paper' },
      ]) {
        const res = await api('post', `/v1/marks-sheets/${id}/cancel`, owner.token, body);
        expect([res.status, res.body.code]).toEqual([400, 'VALIDATION_FAILED']);
      }
      succeeded(await cancelIt(id, 1, 'x'.repeat(500)), 200, 'cancel');
    });

    it('is for an Owner or an Admin of the Institution only', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      expect((await cancelIt(id, 1, 'Wrong paper', annaToken)).status).toBe(403);
      expect((await cancelIt(id, 1, 'Wrong paper', parentToken)).status).toBe(403);
      expect((await cancelIt(id, 1, 'Wrong paper', secondAdmin.token)).status).toBe(404);
      expect((await cancelIt(missing, 1)).status).toBe(404);
      expect((await shownAs(owner.token)).sheet).toMatchObject({ sheetStatus: 1 });
    });
  });

  /** A Locked sheet, as the sheet of the paper stands after Submit and Lock. */
  const lockedSheet = async () => {
    const draft = await saved({ lines: full() }, annaToken, 201);
    const id = draft.sheet!.id;
    succeeded(await submitIt(id, 1, annaToken), 200, 'submit');
    succeeded(await lockIt(id, 2, firstAdmin.token), 200, 'lock');
    return id;
  };
  /** The live publication of the paper's section, written as publishing would. */
  const publishSection = (status: 0 | 1 = 1) =>
    asApp(async (tx) => {
      const { rows } = await sql<{
        society_id: string;
        institution_id: string;
        academic_year_id: string;
        exam_id: string;
        section_id: string;
      }>`select society_id, institution_id, academic_year_id, exam_id, section_id
           from exam_papers where id = ${paperId}`.execute(tx);
      const row = rows[0]!;
      await sql`insert into result_publications (society_id, institution_id, academic_year_id, exam_id,
                  section_id, publication_status, published_by, withdrawn_at, withdrawn_by, withdraw_reason,
                  total_students, passed_students)
                values (${row.society_id}, ${row.institution_id}, ${row.academic_year_id}, ${row.exam_id},
                  ${row.section_id}, ${status}, ${owner.person},
                  ${status === 0 ? sql`now()` : null}, ${status === 0 ? owner.person : null},
                  ${status === 0 ? 'Republish' : null}, 3, 3)`.execute(tx);
    });

  describe('EXM-24 unlock', () => {
    it('takes a Locked sheet back to Submitted, clears the verifier, audits the reason, and lets it be locked again', async () => {
      const id = await lockedSheet();
      const reason = 'A mark was entered against the wrong student';
      const done = succeeded(await unlockIt(id, 3, reason), 200, 'unlock').body
        .data as unknown as Sheet & { sheet: { lockedBy: unknown } };
      expect(done.sheet).toMatchObject({
        version: 4,
        sheetStatus: 2,
        lockedAt: null,
        lockedBy: null,
      });
      expect(done.sheet).toMatchObject({ submittedBy: { displayName: 'Anna Rao' } });
      expect(done.lines).toHaveLength(3);
      expect((await audit(id)).at(-1)).toMatchObject({
        action: 'marks_sheet.unlocked',
        institution_id: first,
        old_values: expect.objectContaining({ sheet_status: 3, locked_by: firstAdmin.person }),
        new_values: expect.objectContaining({ sheet_status: 2, unlock_reason: reason }),
      });
      expect(await sheets(`institutionId=${first}`)).toHaveLength(1);
      succeeded(await lockIt(id, 4, firstAdmin.token), 200, 'lock again');
    });

    it('lets the teacher correct the sheet again once it is unlocked', async () => {
      const id = await lockedSheet();
      const refused = await save({ version: 3, lines: [mark(enrolments.one, 1)] }, annaToken);
      expect([refused.status, refused.body.code]).toEqual([409, 'SHEET_NOT_EDITABLE']);
      succeeded(await unlockIt(id, 3), 200, 'unlock');
      const corrected = succeeded(
        await save(
          {
            version: 4,
            lines: [
              mark(enrolments.one, 41),
              mark(enrolments.two, null),
              mark(enrolments.ten, 100),
            ],
          },
          annaToken,
        ),
        200,
        'save',
      ).body.data as unknown as Sheet;
      expect(corrected.sheet).toMatchObject({ sheetStatus: 2, version: 5 });
    });

    it('is 409 RESULT_PUBLISHED while the section’s result is published, and works once it is withdrawn', async () => {
      const id = await lockedSheet();
      await publishSection();
      const blocked = await unlockIt(id, 3);
      expect([blocked.status, blocked.body.code]).toEqual([409, 'RESULT_PUBLISHED']);
      expect((await shownAs(owner.token)).sheet).toMatchObject({ version: 3, sheetStatus: 3 });
      expect((await audit(id)).map((row) => row.action)).not.toContain('marks_sheet.unlocked');
      await asApp((tx) =>
        sql`update result_publications set publication_status = 0, withdrawn_at = now(),
              withdrawn_by = ${owner.person}, withdraw_reason = 'Mistake found'
            where exam_id = ${examId} and publication_status = 1`.execute(tx),
      );
      succeeded(await unlockIt(id, 3), 200, 'unlock');
    });

    it('is not blocked by a publication that was withdrawn', async () => {
      const id = await lockedSheet();
      await publishSection(0);
      succeeded(await unlockIt(id, 3), 200, 'unlock');
    });

    it('is 409 for a stale version, and for a sheet that is Draft, Submitted or Cancelled', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const id = draft.sheet!.id;
      for (const version of [1, 2]) {
        const notLocked = await unlockIt(id, version);
        expect([notLocked.status, notLocked.body.code]).toEqual([409, 'INVALID_STATE']);
        if (version === 1) succeeded(await submitIt(id, 1, annaToken), 200, 'submit');
      }
      succeeded(await lockIt(id, 2), 200, 'lock');
      const stale = await unlockIt(id, 2);
      expect([stale.status, stale.body.code, stale.body.data]).toEqual([
        409,
        'VERSION_CONFLICT',
        { currentVersion: 3 },
      ]);
      succeeded(await unlockIt(id, 3), 200, 'unlock');
      succeeded(await cancelIt(id, 4), 200, 'cancel');
      const cancelled = await unlockIt(id, 5);
      expect([cancelled.status, cancelled.body.code]).toEqual([409, 'INVALID_STATE']);
    });

    it('does not wait on a change of the same paper: both go through, whatever the order', async () => {
      const id = await lockedSheet();
      const results = await Promise.all([unlockIt(id, 3), edit({ roomName: 'Hall 2' })]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
    });

    it('lets one of two unlocks at once win', async () => {
      const id = await lockedSheet();
      const results = await Promise.all([unlockIt(id, 3), unlockIt(id, 3)]);
      expect(results.map((r) => r.status).toSorted()).toEqual([200, 409]);
    });

    it('needs a reason of 1 to 500 characters that is not only spaces', async () => {
      const id = await lockedSheet();
      for (const body of [
        { version: 3 },
        { version: 3, reason: '' },
        { version: 3, reason: '   ' },
        { version: 3, reason: 'x'.repeat(501) },
        { reason: 'Wrong student' },
      ]) {
        const res = await api('post', `/v1/marks-sheets/${id}/unlock`, owner.token, body);
        expect([res.status, res.body.code]).toEqual([400, 'VALIDATION_FAILED']);
      }
      succeeded(await unlockIt(id, 3, 'x'.repeat(500)), 200, 'unlock');
    });

    it('is for a Society Owner only: an Admin, a teacher and a parent are refused, and another Society’s Owner finds nothing', async () => {
      const id = await lockedSheet();
      expect((await unlockIt(id, 3, undefined, firstAdmin.token)).status).toBe(403);
      expect((await unlockIt(id, 3, undefined, annaToken)).status).toBe(403);
      expect((await unlockIt(id, 3, undefined, parentToken)).status).toBe(403);
      expect((await unlockIt(id, 3, undefined, otherOwner.token)).status).toBe(404);
      expect((await unlockIt(missing, 3)).status).toBe(404);
      expect(
        (
          await api('post', '/v1/marks-sheets/nope/unlock', owner.token, {
            version: 3,
            reason: 'x',
          })
        ).status,
      ).toBe(404);
      expect((await shownAs(owner.token)).sheet).toMatchObject({ version: 3, sheetStatus: 3 });
    });
  });

  describe('EXM-18 one student’s marks', () => {
    interface Saved {
      examId: string;
      studentId: string;
      marks: {
        examPaperId: string;
        marksSheet: { id: string; version: number; sheetStatus: number };
        isAbsent: boolean;
        obtainedMarks: number | null;
        remarks: string | null;
      }[];
    }
    const savedFor = async (studentId: string, marks: object[], token = owner.token) =>
      succeeded(await studentMarks(studentId, marks, token), 200, 'student marks').body
        .data as unknown as Saved;

    it('creates a Draft on each paper that has none, and changes the student’s line on one that has', async () => {
      await saved({ lines: full() }, annaToken, 201);
      const done = await savedFor(studentIds.one, [
        paperMark(paperId, 55, 'ok'),
        paperMark(paper2Id, null),
      ]);
      expect(done).toMatchObject({ examId, studentId: studentIds.one });
      expect(done.marks).toMatchObject([
        { examPaperId: paperId, isAbsent: false, obtainedMarks: 55, remarks: 'ok' },
        { examPaperId: paper2Id, isAbsent: true, obtainedMarks: null, remarks: null },
      ]);
      expect(done.marks[0]!.marksSheet).toMatchObject({ version: 2, sheetStatus: 1 });
      expect(done.marks[1]!.marksSheet).toMatchObject({ version: 1, sheetStatus: 1 });
      const onFirst = await shownAs(owner.token);
      expect(onFirst.lines.map((l) => [l.studentEnrolmentId, l.obtainedMarks]).toSorted()).toEqual(
        [
          [enrolments.one, 55],
          [enrolments.two, null],
          [enrolments.ten, 100],
        ].toSorted(),
      );
      const onSecond = (await api('get', sheetPath(paper2Id), owner.token)).body
        .data as unknown as Sheet;
      expect(onSecond.lines).toHaveLength(1);
      expect(onSecond.sheet).toMatchObject({ sheetStatus: 1 });
      expect((await audit(done.marks[1]!.marksSheet.id)).at(-1)).toMatchObject({
        action: 'marks_sheet.created',
        institution_id: expect.any(String),
      });
    });

    it('writes only the student’s line, so the stamps of the others stay, and nothing for a mark already there', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      const before = await storedLines(draft.sheet!.id);
      await savedFor(studentIds.one, [paperMark(paperId, 41)], firstAdmin.token);
      const now = await storedLines(draft.sheet!.id);
      const others = (rows: typeof before) =>
        rows.filter((l) => l.student_enrolment_id !== enrolments.one);
      expect(others(now)).toEqual(others(before));
      expect(now.find((l) => l.student_enrolment_id === enrolments.one)).toMatchObject({
        obtained_marks: '41.00',
        updated_by: firstAdmin.person,
      });
      const same = await savedFor(studentIds.one, [paperMark(paperId, 41)]);
      expect(same.marks[0]!.marksSheet.version).toBe(2);
    });

    it('keeps the remark a line holds when the request leaves remarks out, and clears it only for an explicit null', async () => {
      await saved(
        {
          lines: [
            mark(enrolments.one, 40, 'check'),
            mark(enrolments.two, null),
            mark(enrolments.ten, 100),
          ],
        },
        annaToken,
        201,
      );
      const remarkOf = async () =>
        (await shownAs(owner.token)).lines.find((l) => l.studentEnrolmentId === enrolments.one)!
          .remarks;
      const kept = await savedFor(studentIds.one, [paperMark(paperId, 45)]);
      expect(kept.marks[0]).toMatchObject({ obtainedMarks: 45, remarks: 'check' });
      expect(await remarkOf()).toBe('check');
      await savedFor(studentIds.one, [{ ...paperMark(paperId, 46), remarks: null }]);
      expect(await remarkOf()).toBeNull();
    });

    it('keeps a Submitted sheet Submitted and tells the admins, as EXM-12 does', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      succeeded(await submitIt(draft.sheet!.id, 1, annaToken), 200, 'submit');
      const done = await savedFor(studentIds.one, [paperMark(paperId, 42)], annaToken);
      expect(done.marks[0]!.marksSheet).toMatchObject({ version: 3, sheetStatus: 2 });
      expect(await noticeKeys()).toContain(`marks-changed:${draft.sheet!.id}:v3`);
      await drain();
      expect((await inboxOf(owner.token)).map((n) => n.title)).toContain('Marks changed');
    });

    it('is all or none: a Locked sheet refuses the whole request', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      succeeded(await submitIt(draft.sheet!.id, 1, annaToken), 200, 'submit');
      succeeded(await lockIt(draft.sheet!.id, 2), 200, 'lock');
      const res = await studentMarks(studentIds.one, [
        paperMark(paper2Id, 10),
        paperMark(paperId, 5),
      ]);
      expect([res.status, res.body.code]).toEqual([409, 'SHEET_NOT_EDITABLE']);
      const onSecond = (await api('get', sheetPath(paper2Id), owner.token)).body
        .data as unknown as Sheet;
      expect(onSecond.sheet).toBeNull();
    });

    it('lets a teacher mark only the papers they teach, refusing the request before writing', async () => {
      await savedFor(studentIds.one, [paperMark(paperId, 5)], annaToken);
      const mixed = await studentMarks(
        studentIds.two,
        [paperMark(paperId, 6), paperMark(paper2Id, 7)],
        annaToken,
      );
      expect([mixed.status, mixed.body.code]).toEqual([403, 'NOT_ASSIGNED']);
      expect((await shownAs(owner.token)).lines.map((l) => l.studentEnrolmentId)).toEqual([
        enrolments.one,
      ]);
      expect((await studentMarks(studentIds.two, [paperMark(paper2Id, 7)], benToken)).status).toBe(
        200,
      );
      expect((await studentMarks(studentIds.two, [paperMark(paperId, 7)], devToken)).status).toBe(
        404,
      );
    });

    it('refuses a student who is not on a paper’s roll, and marks above a paper’s own maximum', async () => {
      const res = await studentMarks(missing, [paperMark(paperId, 5)]);
      expect([res.status, res.body.code, fieldsOf(res)]).toEqual([
        422,
        'STUDENT_NOT_IN_SECTION',
        { 'marks[0].examPaperId': 'STUDENT_NOT_IN_SECTION' },
      ]);
      const over = await studentMarks(studentIds.one, [
        paperMark(paperId, 100),
        paperMark(paper2Id, 51),
      ]);
      expect([over.status, over.body.code, fieldsOf(over)]).toEqual([
        422,
        'MARKS_ABOVE_MAX',
        { 'marks[1].obtainedMarks': 'MARKS_ABOVE_MAX' },
      ]);
      expect((await shownAs(owner.token)).sheet).toBeNull();
    });

    it('refuses a paper of another exam, a removed paper and an exam out of reach, 404', async () => {
      const otherExam = (
        succeeded(
          await api('post', '/v1/exams', owner.token, {
            institutionId: first,
            name: 'Unit Test 2',
            examType: 1,
            startDate: '2026-09-10',
            endDate: '2026-09-14',
          }),
          201,
          'exam',
        ).body.data as { id: string }
      ).id;
      expect(
        (await studentMarks(studentIds.one, [paperMark(paperId, 5)], owner.token, otherExam))
          .status,
      ).toBe(404);
      expect((await studentMarks(studentIds.one, [paperMark(missing, 5)])).status).toBe(404);
      succeeded(await api('delete', `/v1/exam-papers/${paper2Id}`, owner.token), 200, 'paper');
      expect((await studentMarks(studentIds.one, [paperMark(paper2Id, 5)])).status).toBe(404);
      expect(
        (await studentMarks(studentIds.one, [paperMark(paperId, 5)], secondAdmin.token)).status,
      ).toBe(404);
      expect(
        (await studentMarks(studentIds.one, [paperMark(paperId, 5)], owner.token, missing)).status,
      ).toBe(404);
      expect(
        (await api('put', `/v1/exams/${examId}/students/nope/marks`, owner.token, { marks: [] }))
          .status,
      ).toBe(404);
    });

    it('refuses a malformed body, and a parent', async () => {
      const refused = async (marks: unknown) => {
        const res = await api(
          'put',
          `/v1/exams/${examId}/students/${studentIds.one}/marks`,
          owner.token,
          { marks },
        );
        return [res.status, res.body.code, fieldsOf(res)];
      };
      expect((await refused([]))[0]).toBe(400);
      expect((await refused(undefined))[0]).toBe(400);
      expect(await refused([paperMark(paperId, 1), paperMark(paperId, 2)])).toEqual([
        400,
        'VALIDATION_FAILED',
        { 'marks[1].examPaperId': 'DUPLICATE' },
      ]);
      expect(await refused([{ examPaperId: paperId, isAbsent: true, obtainedMarks: 5 }])).toEqual([
        400,
        'VALIDATION_FAILED',
        { 'marks[0].obtainedMarks': 'INVALID_VALUE' },
      ]);
      expect(
        (await studentMarks(studentIds.one, [paperMark(paperId, 1)], parentToken)).status,
      ).toBe(403);
    });
  });

  describe('a paper that has marks (EXM-07 and EXM-08)', () => {
    it('lets the maximum and the day change while there are no marks, and the rest always', async () => {
      succeeded(await edit({ maxMarks: 80 }), 200, 'paper');
      const draft = await saved({ lines: [mark(enrolments.one, 40)] }, annaToken, 201);
      expect(draft.paper.maxMarks).toBe(80);
      for (const [fields, version] of [
        [{ roomName: 'Hall 2' }, 2],
        [{ passingMarks: 30 }, 3],
        [{ startTime: '10:00' }, 4],
      ] as const) {
        succeeded(await edit(fields, version), 200, 'paper');
      }
    });

    it('refuses a new maximum or day for a paper that has a sheet, Draft, Submitted or Locked: 409 PAPER_HAS_MARKS', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      await refuse();
      await submit(draft.sheet!.id);
      await refuse();
      await lock(draft.sheet!.id);
      await refuse();
    });

    it('frees the maximum and the day again once the sheet is Cancelled', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      await cancel(draft.sheet!.id);
      succeeded(await edit({ maxMarks: 90 }), 200, 'paper');
    });

    it('takes a Draft sheet away with the paper, Cancelled with its lines kept and audited', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      succeeded(await remove(), 200, 'paper');
      const stored = await storedLines(draft.sheet!.id);
      expect(stored).toHaveLength(3);
      const [created, cancelled] = await audit(draft.sheet!.id);
      expect(created).toMatchObject({ action: 'marks_sheet.created' });
      expect(cancelled).toMatchObject({
        action: 'marks_sheet.cancelled',
        institution_id: first,
        new_values: expect.objectContaining({
          sheet_status: 0,
          cancel_reason: 'The paper was removed',
        }),
      });
      expect((await read()).status).toBe(404);
    });

    it('refuses to remove a paper whose marks are Submitted or Locked, and removes nothing', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      await submit(draft.sheet!.id);
      let res = await remove();
      expect([res.status, res.body.code]).toEqual([409, 'PAPER_HAS_MARKS']);
      await lock(draft.sheet!.id);
      res = await remove();
      expect([res.status, res.body.code]).toEqual([409, 'PAPER_HAS_MARKS']);
      expect((await read()).status).toBe(200);
    });

    it('removes a paper whose sheet was Cancelled', async () => {
      const draft = await saved({ lines: full() }, annaToken, 201);
      await cancel(draft.sheet!.id);
      succeeded(await remove(), 200, 'paper');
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
