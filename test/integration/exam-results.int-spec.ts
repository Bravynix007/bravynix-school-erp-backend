import { Kysely, PostgresDialect } from 'kysely';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit, succeeded } from '../support/school-kit.js';
import { signInMobile } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const missing = '0192f3b0-0000-7000-8000-00000000ffff';
const TEACHER = 4;
const parentEmail = `${Math.random().toString(36).slice(2)}@parent.test`;

interface Result {
  exam: { id: string; name: string; examType: number };
  sectionId: string;
  papers: {
    id: string;
    subject: { name: string };
    examDate: string;
    maxMarks: number;
    passingMarks: number;
    sheetStatus: number | null;
  }[];
  students: {
    studentEnrolmentId: string;
    rollNumber: string;
    firstName: string;
    totalObtained: number;
    totalMax: number;
    percentage: number | null;
    gradeName: string | null;
    isPassed: boolean | null;
    marks: { examPaperId: string; isAbsent: boolean; obtainedMarks: number | null }[];
  }[];
}
interface Preview {
  examId: string;
  sectionId: string;
  totalStudents: number;
  passedStudents: number;
  classAveragePercentage: number | null;
  blockers: {
    code: string;
    papers?: { examPaperId: string; subject: { name: string }; sheetStatus: number | null }[];
  }[];
}

const mark = (studentEnrolmentId: string, obtainedMarks: number | null, remarks?: string) => ({
  studentEnrolmentId,
  isAbsent: obtainedMarks === null,
  obtainedMarks,
  ...(remarks === undefined ? {} : { remarks }),
});

describe('Results: EXM-19 and EXM-20 (API design 10.16)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let owner: SignedInPerson;
  let firstAdmin: SignedInPerson;
  let secondAdmin: SignedInPerson;
  let annaToken: string;
  let benToken: string;
  let parentToken: string;
  let first: string;
  let examId: string;
  let sectionA: string;
  let sectionB: string;
  let mathsPaper: string;
  let sciencePaper: string;
  let enrolments: { asha: string; bala: string; meera: string };

  const results = (query: string, token = owner.token, exam = examId) =>
    api('get', `/v1/exams/${exam}/results${query}`, token);
  const preview = (query: string, token = owner.token, exam = examId) =>
    api('get', `/v1/exams/${exam}/results/preview${query}`, token);
  const live = async (token = owner.token) =>
    succeeded(await results(`?sectionId=${sectionA}`, token), 200, 'results').body
      .data as unknown as Result;
  const shown = async (token = owner.token) =>
    succeeded(await preview(`?sectionId=${sectionA}`, token), 200, 'preview').body
      .data as unknown as Preview;
  const sheetOf = async (paperId: string) =>
    (
      succeeded(
        await api('get', `/v1/exam-papers/${paperId}/marks-sheet`, owner.token),
        200,
        'sheet',
      ).body.data as unknown as { sheet: { id: string; version: number } | null }
    ).sheet;
  const enter = async (paperId: string, lines: object[]) =>
    succeeded(
      await api('put', `/v1/exam-papers/${paperId}/marks-sheet`, owner.token, { lines }),
      201,
      'marks',
    );
  /** Maths and Science of three students (API design 10.16 worked through in the tests below). */
  const markEverything = async () => {
    await enter(mathsPaper, [
      mark(enrolments.asha, 90.5, 'Well done'),
      mark(enrolments.bala, null),
      mark(enrolments.meera, 40),
    ]);
    await enter(sciencePaper, [
      mark(enrolments.asha, 45),
      mark(enrolments.bala, 30),
      mark(enrolments.meera, 10),
    ]);
  };
  const lockBoth = async () => {
    for (const paperId of [mathsPaper, sciencePaper]) {
      const draft = (await sheetOf(paperId))!;
      succeeded(
        await api('post', `/v1/marks-sheets/${draft.id}/submit`, owner.token, {
          version: draft.version,
        }),
        200,
        'submit',
      );
      const submitted = (await sheetOf(paperId))!;
      succeeded(
        await api('post', `/v1/marks-sheets/${submitted.id}/lock`, owner.token, {
          version: submitted.version,
        }),
        200,
        'lock',
      );
    }
  };
  const band = async (name: string, minPercentage: number, maxPercentage: number) =>
    succeeded(
      await api('post', '/v1/grade-bands', owner.token, {
        institutionId: first,
        name,
        minPercentage,
        maxPercentage,
      }),
      201,
      'band',
    );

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
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    await clearLoginState(ownerDb);
    const admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    const predefinedClass = (await kit.masters(admin, 'predefined-classes')).find(
      (c) => c.code === 'C10',
    )!.id;
    const predefinedSections = await kit.masters(admin, 'predefined-sections');
    const sectionCode = (code: string) => predefinedSections.find((s) => s.code === code)!.id;
    const society = await kit.society(admin);
    owner = await fixtures.owner(society);
    first = await kit.institution(owner.token, categoryId);
    const second = await kit.institution(owner.token, categoryId);
    const year = await kit.year(owner.token, first);
    await kit.year(owner.token, second);
    firstAdmin = await fixtures.institutionAdmin(society, [first]);
    secondAdmin = await fixtures.institutionAdmin(society, [second]);
    examId = (
      succeeded(
        await api('post', '/v1/exams', owner.token, {
          institutionId: first,
          name: 'Term 1',
          examType: 2,
          startDate: '2026-08-10',
          endDate: '2026-08-14',
        }),
        201,
        'exam',
      ).body.data as { id: string }
    ).id;
    const classId = await kit.klass(owner.token, first, predefinedClass);
    sectionA = await kit.section(owner.token, classId, sectionCode('A'));
    sectionB = await kit.section(owner.token, classId, sectionCode('B'));
    const maths = await kit.subject(owner.token, 'Mathematics');
    const science = await kit.subject(owner.token, 'Science');
    const person = (name: string) =>
      kit.staff(owner.token, first, categoryId, { firstName: name, lastName: 'Rao' });
    const anna = await person('Anna');
    const ben = await person('Ben');
    for (const [staff, subjectIds] of [
      [anna, [maths]],
      [ben, [maths, science]],
    ] as const) {
      succeeded(
        await api('put', `/v1/staff/${staff.id}/subjects`, owner.token, { subjectIds }),
        200,
        'subjects',
      );
    }
    // Anna teaches Mathematics in section A; Ben teaches Science there only on the datesheet, and has no assignment.
    succeeded(
      await api('post', '/v1/teaching-assignments', owner.token, {
        staffMemberId: anna.id,
        academicYearId: year,
        sectionId: sectionA,
        subjectId: maths,
      }),
      201,
      'assignment',
    );
    annaToken = await kit.actingAs(anna.person.email, TEACHER, society);
    benToken = await kit.actingAs(ben.person.email, TEACHER, society);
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
    await pupil(sectionA, '10', 'Meera');
    await pupil(sectionA, '1', 'Asha', {
      guardians: [
        {
          firstName: 'Ravi',
          relation: 1,
          phone: { countryCode: '91', number: '9845012345' },
          email: parentEmail,
          isPrimary: true,
          isEmergencyContact: true,
        },
      ],
    });
    await pupil(sectionA, '2', 'Bala');
    await pupil(sectionB, '1', 'Chitra');
    parentToken = (await signInMobile(t, parentEmail)).accessToken;
    const paper = async (subjectId: string, date: string, max: number, pass: number, by: string) =>
      (
        succeeded(
          await api('post', `/v1/exams/${examId}/papers`, owner.token, {
            sectionId: sectionA,
            subjectId,
            examDate: date,
            startTime: '09:00',
            endTime: '11:00',
            maxMarks: max,
            passingMarks: pass,
            subjectTeacherStaffMemberId: by,
          }),
          201,
          'paper',
        ).body.data as { id: string }
      ).id;
    mathsPaper = await paper(maths, '2026-08-10', 100, 35, anna.id);
    sciencePaper = await paper(science, '2026-08-11', 50, 20, ben.id);
    const roll = (
      succeeded(
        await api('get', `/v1/exam-papers/${mathsPaper}/marks-sheet`, owner.token),
        200,
        'roll',
      ).body.data as unknown as { roster: { firstName: string; studentEnrolmentId: string }[] }
    ).roster;
    const enrolmentOf = (name: string) =>
      roll.find((s) => s.firstName === name)!.studentEnrolmentId;
    enrolments = {
      asha: enrolmentOf('Asha'),
      bala: enrolmentOf('Bala'),
      meera: enrolmentOf('Meera'),
    };
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('EXM-19 live results', () => {
    it('lists the section’s roll by roll number with nothing marked yet, and the papers with no sheet', async () => {
      const found = await live();
      expect(found.exam).toEqual({ id: examId, name: 'Term 1', examType: 2 });
      expect(found.sectionId).toBe(sectionA);
      expect(
        found.papers.map((p) => [p.subject.name, p.maxMarks, p.passingMarks, p.sheetStatus]),
      ).toEqual([
        ['Mathematics', 100, 35, null],
        ['Science', 50, 20, null],
      ]);
      expect(found.students.map((s) => s.rollNumber)).toEqual(['1', '2', '10']);
      expect(found.students[0]).toMatchObject({
        firstName: 'Asha',
        totalObtained: 0,
        totalMax: 0,
        percentage: null,
        gradeName: null,
        isPassed: null,
        marks: [],
      });
    });

    it('adds up the marks as they stand, Draft included, with the grade of the Institution, and never shows a remark', async () => {
      await band('A', 80, 100);
      await band('C', 30, 79.99);
      await markEverything();
      const found = await live();
      const by = Object.fromEntries(found.students.map((s) => [s.firstName, s]));
      expect(found.papers.map((p) => p.sheetStatus)).toEqual([1, 1]);
      expect(by.Asha).toMatchObject({
        totalObtained: 135.5,
        totalMax: 150,
        percentage: 90.33,
        gradeName: 'A',
        isPassed: true,
      });
      // Absent in Mathematics: 30 of 150, a fail, and under every band.
      expect(by.Bala).toMatchObject({
        totalObtained: 30,
        totalMax: 150,
        percentage: 20,
        gradeName: null,
        isPassed: false,
      });
      // 40 in Mathematics passes, 10 in Science does not: one failed paper fails the student.
      expect(by.Meera).toMatchObject({
        totalObtained: 50,
        totalMax: 150,
        percentage: 33.33,
        gradeName: 'C',
        isPassed: false,
      });
      expect(by.Bala!.marks).toEqual([
        { examPaperId: mathsPaper, isAbsent: true, obtainedMarks: null },
        { examPaperId: sciencePaper, isAbsent: false, obtainedMarks: 30 },
      ]);
      expect(JSON.stringify(found)).not.toContain('Well done');
    });

    it('counts a student only on the papers they have a mark on, so a marked paper alone is a result', async () => {
      await enter(mathsPaper, [mark(enrolments.asha, 80)]);
      const found = await live();
      expect(found.students.find((s) => s.firstName === 'Asha')).toMatchObject({
        totalObtained: 80,
        totalMax: 100,
        percentage: 80,
        isPassed: true,
      });
      expect(found.students.find((s) => s.firstName === 'Bala')).toMatchObject({ totalMax: 0 });
    });

    it('treats a cancelled sheet as no sheet', async () => {
      await markEverything();
      const draft = (await sheetOf(mathsPaper))!;
      succeeded(
        await api('post', `/v1/marks-sheets/${draft.id}/cancel`, owner.token, {
          version: draft.version,
          reason: 'Wrong paper',
        }),
        200,
        'cancel',
      );
      const found = await live();
      expect(found.papers.map((p) => p.sheetStatus)).toEqual([null, 1]);
      expect(found.students.find((s) => s.firstName === 'Asha')).toMatchObject({ totalMax: 50 });
    });

    it('lets an Institution Admin and the teacher of the section read it, and no other teacher or parent', async () => {
      expect((await results(`?sectionId=${sectionA}`, firstAdmin.token)).status).toBe(200);
      expect((await results(`?sectionId=${sectionA}`, annaToken)).status).toBe(200);
      const other = await results(`?sectionId=${sectionA}`, benToken);
      expect([other.status, other.body.code]).toEqual([403, 'NOT_ASSIGNED']);
      expect((await results(`?sectionId=${sectionA}`, parentToken)).status).toBe(403);
    });

    it('is 404 beyond the caller’s reach and for what is not there, and 400 without a section', async () => {
      expect((await results(`?sectionId=${sectionA}`, secondAdmin.token)).status).toBe(404);
      expect((await results(`?sectionId=${sectionA}`, owner.token, missing)).status).toBe(404);
      expect((await results(`?sectionId=${missing}`)).status).toBe(404);
      const none = await results('');
      expect([none.status, none.body.code]).toEqual([400, 'VALIDATION_FAILED']);
      expect(none.body.errors).toContainEqual(
        expect.objectContaining({ field: 'sectionId', code: 'REQUIRED' }),
      );
      expect((await results('?sectionId=nope')).status).toBe(400);
    });

    it('shows a section with no paper as an empty roll', async () => {
      const found = succeeded(await results(`?sectionId=${sectionB}`), 200, 'results').body
        .data as unknown as Result;
      expect(found.papers).toEqual([]);
      expect(found.students).toEqual([]);
    });
  });

  describe('EXM-20 preview', () => {
    it('names the papers still open and the missing grade bands, with what the students come to now', async () => {
      await markEverything();
      const found = await shown();
      expect(found).toMatchObject({
        examId,
        sectionId: sectionA,
        totalStudents: 3,
        passedStudents: 1,
        classAveragePercentage: 47.89,
      });
      expect(found.blockers).toEqual([
        {
          code: 'SHEETS_NOT_LOCKED',
          papers: [
            {
              examPaperId: mathsPaper,
              subject: expect.objectContaining({ name: 'Mathematics' }),
              sheetStatus: 1,
            },
            {
              examPaperId: sciencePaper,
              subject: expect.objectContaining({ name: 'Science' }),
              sheetStatus: 1,
            },
          ],
        },
        { code: 'NO_GRADE_BANDS' },
      ]);
    });

    it('lists a paper with no sheet as open, with no status', async () => {
      await enter(mathsPaper, [mark(enrolments.asha, 80)]);
      const found = await shown();
      expect(found.blockers[0]!.papers!.map((p) => [p.subject.name, p.sheetStatus])).toEqual([
        ['Mathematics', 1],
        ['Science', null],
      ]);
    });

    it('has no blocker once every paper is Locked and the Institution has a grade band', async () => {
      await markEverything();
      await lockBoth();
      await band('A', 0, 100);
      const found = await shown(firstAdmin.token);
      expect(found.blockers).toEqual([]);
      expect(found).toMatchObject({ totalStudents: 3, passedStudents: 1 });
    });

    it('names a section with no paper', async () => {
      await band('A', 0, 100);
      const found = succeeded(await preview(`?sectionId=${sectionB}`), 200, 'preview').body
        .data as unknown as Preview;
      expect(found).toMatchObject({ totalStudents: 0, classAveragePercentage: null });
      expect(found.blockers).toEqual([{ code: 'NO_PAPERS' }]);
    });

    it('is for an Owner or an Admin of the Institution only', async () => {
      expect((await preview(`?sectionId=${sectionA}`, annaToken)).status).toBe(403);
      expect((await preview(`?sectionId=${sectionA}`, parentToken)).status).toBe(403);
      expect((await preview(`?sectionId=${sectionA}`, secondAdmin.token)).status).toBe(404);
      expect((await preview(`?sectionId=${sectionA}`, owner.token, missing)).status).toBe(404);
      expect((await preview('')).status).toBe(400);
    });
  });
});
