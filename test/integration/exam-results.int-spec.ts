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
    photoFileId: string | null;
    totalObtained: number;
    totalMax: number;
    percentage: number | null;
    gradeName: string | null;
    isPassed: boolean | null;
    marks: { examPaperId: string; isAbsent: boolean; obtainedMarks: number | null }[];
  }[];
}
interface Publication {
  id: string;
  examId: string;
  sectionId: string;
  publicationStatus: number;
  publishedAt: string;
  totalStudents: number;
  passedStudents: number;
  classAveragePercentage: number | null;
  withdrawnAt: string | null;
  withdrawReason: string | null;
}
interface Preview {
  publication: { id: string; publishedAt: string } | null;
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

interface StudentCard {
  exam: { id: string; name: string; examType: number };
  publishedAt: string | null;
  totalObtained: number;
  totalMax: number;
  percentage: number;
  gradeName: string | null;
  isPassed: boolean;
  subjects: {
    subject: string;
    maxMarks: number;
    passingMarks: number;
    obtainedMarks: number | null;
    isAbsent: boolean;
    verifiedBy: string | null;
  }[];
}

describe('Results: EXM-19 to EXM-23 (API design 10.16)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let database: DatabaseService;
  let runner: JobRunner;
  let societyId: string;
  let owner: SignedInPerson;
  let firstAdmin: SignedInPerson;
  let secondAdmin: SignedInPerson;
  let annaToken: string;
  let benToken: string;
  let parentToken: string;
  let first: string;
  let ashaPhoto: string;
  let examId: string;
  let sectionA: string;
  let sectionB: string;
  let mathsPaper: string;
  let sciencePaper: string;
  let enrolments: { asha: string; bala: string; meera: string };
  let pupils: { asha: string; bala: string; chitra: string };
  let otherYear: string;
  let secondSection: string;
  let secondEnrolment: string;

  const results = (query: string, token = owner.token, exam = examId) =>
    api('get', `/v1/exams/${exam}/results${query}`, token);
  const preview = (query: string, token = owner.token, exam = examId) =>
    api('get', `/v1/exams/${exam}/results/preview${query}`, token);
  const cardsOf = (studentId: string, token: string, query = '') =>
    api('get', `/v1/students/${studentId}/results${query}`, token);
  const cards = async (studentId: string, token: string, query = '') =>
    (
      succeeded(await cardsOf(studentId, token, query), 200, 'student results').body
        .data as unknown as { studentId: string; academicYearId: string; results: StudentCard[] }
    ).results;
  const yearsOf = async (studentId: string, token: string, query = '') =>
    (
      succeeded(await cardsOf(studentId, token, query), 200, 'student results').body
        .data as unknown as {
        academicYearId: string;
        years: { id: string; name: string; isCurrent: boolean }[];
      }
    ).years;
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

  /** A raw write as the app role, for what the tables themselves must refuse. */
  const asApp = <T>(
    work: (tx: Parameters<Parameters<DatabaseService['transaction']>[1]>[0]) => Promise<T>,
  ) =>
    database.transaction(
      { societyId, institutionIds: [first], roleCode: 2, personId: owner.person },
      work,
    );
  const stamp = () => sql`now(), ${owner.person}::uuid, 'Wrong marks'`;
  const rawPublication = (columns: ReturnType<typeof sql>, values: ReturnType<typeof sql>) =>
    asApp((tx) =>
      sql`insert into result_publications (society_id, institution_id, academic_year_id, exam_id, section_id,
            published_by, ${columns})
          values (${societyId}, ${first},
            (select academic_year_id from exams where id = ${examId}), ${examId}, ${sectionA},
            ${owner.person}, ${values})`.execute(tx),
    );

  /** What the app role reads of the frozen results of a publication, by roll number. */
  const frozen = (publicationId: string) =>
    database.transaction(
      { societyId, institutionIds: [first], roleCode: 2, personId: owner.person },
      async (tx) =>
        (
          await sql<{
            first_name: string;
            total_obtained: string;
            total_max: number;
            percentage: string;
            grade_name: string | null;
            is_passed: boolean;
            subject_results: {
              subject: string;
              max: number;
              pass: number;
              obtained: number | null;
              absent: boolean;
              verified_by: string;
            }[];
          }>`select s.first_name, r.total_obtained, r.total_max, r.percentage, r.grade_name, r.is_passed,
                r.subject_results
              from published_results r
              join student_enrolments e on e.id = r.student_enrolment_id
              join students s on s.id = e.student_id
              where r.result_publication_id = ${publicationId}
              order by s.first_name`.execute(tx)
        ).rows,
    );
  const publicationRows = () =>
    database.transaction(
      { societyId, institutionIds: [first], roleCode: 2, personId: owner.person },
      async (tx) =>
        (
          await sql<{ id: string; publication_status: number }>`
            select id, publication_status from result_publications where exam_id = ${examId}
            order by created_at, id`.execute(tx)
        ).rows,
    );
  /** A frozen result of `enrolment` on a publication with none, as the app role writes it. */
  const rawFrozen = async (
    enrolment: string,
    over: {
      totalObtained?: number;
      totalMax?: number;
      percentage?: number;
      subjects?: string;
    } = {},
  ) => {
    await rawPublication(sql`total_students, passed_students`, sql`1, 1`);
    const [publication] = await publicationRows();
    return asApp((tx) =>
      sql`insert into published_results (result_publication_id, student_enrolment_id, society_id, institution_id,
            total_obtained, total_max, percentage, is_passed, subject_results)
          values (${publication!.id}, ${enrolment}, ${societyId}, ${first},
            ${over.totalObtained ?? 10}, ${over.totalMax ?? 100}, ${over.percentage ?? 10}, true,
            ${over.subjects ?? '[]'}::jsonb)`.execute(tx),
    );
  };

  const publish = (body: object, token = owner.token, exam = examId) =>
    api('post', `/v1/exams/${exam}/publications`, token, body);
  const published = async (token = owner.token) =>
    succeeded(await publish({ sectionId: sectionA }, token), 201, 'publication').body
      .data as unknown as Publication;
  const withdraw = (id: string, body: object, token = owner.token) =>
    api('post', `/v1/result-publications/${id}/withdraw`, token, body);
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
  /** Everything an admin does before publishing: marks, locks and one grade band. */
  const readyToPublish = async () => {
    await markEverything();
    await lockBoth();
    return band('A', 80, 100);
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
    database = t.app.get(DatabaseService);
    runner = t.app.get(JobRunner);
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
    societyId = society;
    owner = await fixtures.owner(society);
    first = await kit.institution(owner.token, categoryId);
    const second = await kit.institution(owner.token, categoryId);
    const year = await kit.year(owner.token, first);
    otherYear = await kit.year(owner.token, second);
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
    const secondClass = await kit.klass(owner.token, second, predefinedClass);
    secondSection = await kit.section(owner.token, secondClass, sectionCode('A'));
    await kit.student(
      owner.token,
      second,
      { academicYearId: otherYear, classId: secondClass, sectionId: secondSection },
      {
        firstName: 'Dev',
        enrolment: {
          academicYearId: otherYear,
          classId: secondClass,
          sectionId: secondSection,
          rollNumber: '1',
        },
      },
    );
    secondEnrolment = await database.transaction(
      { societyId, institutionIds: [second], roleCode: 2, personId: owner.person },
      async (tx) =>
        (await sql<{ id: string }>`select id from student_enrolments`.execute(tx)).rows[0]!.id,
    );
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
    ashaPhoto = await kit.readyFile(owner.token, first, { purpose: 3 }, true);
    const asha = await pupil(sectionA, '1', 'Asha', {
      photoFileId: ashaPhoto,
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
    const bala = await pupil(sectionA, '2', 'Bala');
    const chitra = await pupil(sectionB, '1', 'Chitra');
    pupils = { asha: asha.id, bala: bala.id, chitra: chitra.id };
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
      expect(found.students.map((s) => s.photoFileId)).toEqual([ashaPhoto, null, null]);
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

  describe('EXM-21 publish', () => {
    it('refuses while a paper’s marks are not Locked, naming the papers, and writes nothing', async () => {
      await markEverything();
      await band('A', 80, 100);
      const draft = (await sheetOf(mathsPaper))!;
      succeeded(
        await api('post', `/v1/marks-sheets/${draft.id}/submit`, owner.token, {
          version: draft.version,
        }),
        200,
        'submit',
      );
      const submitted = (await sheetOf(mathsPaper))!;
      succeeded(
        await api('post', `/v1/marks-sheets/${submitted.id}/lock`, owner.token, {
          version: submitted.version,
        }),
        200,
        'lock',
      );
      const res = await publish({ sectionId: sectionA });
      expect([res.status, res.body.code]).toEqual([422, 'SHEETS_NOT_LOCKED']);
      expect(res.body.data).toEqual({
        papers: [{ examPaperId: sciencePaper, subject: 'Science', sheetStatus: 1 }],
      });
      expect(await publicationRows()).toEqual([]);
    });

    it('refuses an Institution without a grade band, and a section without a paper', async () => {
      await markEverything();
      await lockBoth();
      const noBands = await publish({ sectionId: sectionA });
      expect([noBands.status, noBands.body.code]).toEqual([422, 'NO_GRADE_BANDS']);
      const noPapers = await publish({ sectionId: sectionB });
      expect([noPapers.status, noPapers.body.code]).toEqual([422, 'NO_PAPERS']);
      expect(await publicationRows()).toEqual([]);
    });

    it('freezes each student’s result with the grade and who verified each paper, and tells the section’s guardians', async () => {
      await readyToPublish();
      const found = await published();
      expect(found).toMatchObject({
        examId,
        sectionId: sectionA,
        publicationStatus: 1,
        totalStudents: 3,
        passedStudents: 1,
        classAveragePercentage: 47.89,
        withdrawnAt: null,
      });
      const rows = await frozen(found.id);
      expect(rows.map((row) => row.first_name)).toEqual(['Asha', 'Bala', 'Meera']);
      expect(rows[0]).toMatchObject({
        total_obtained: '135.50',
        total_max: 150,
        percentage: '90.33',
        grade_name: 'A',
        is_passed: true,
      });
      expect(rows[0]!.subject_results).toEqual([
        {
          subject: 'Mathematics',
          max: 100,
          pass: 35,
          obtained: 90.5,
          absent: false,
          verified_by: expect.any(String),
        },
        {
          subject: 'Science',
          max: 50,
          pass: 20,
          obtained: 45,
          absent: false,
          verified_by: expect.any(String),
        },
      ]);
      expect(rows[0]!.subject_results[0]!.verified_by).not.toBe('');
      expect(rows[1]).toMatchObject({ percentage: '20.00', grade_name: null, is_passed: false });
      expect(rows[1]!.subject_results[0]).toMatchObject({ obtained: null, absent: true });
      expect(JSON.stringify(rows)).not.toContain('Well done');

      const audit = await readAuditRows<{ action: string; new_values: { total_students: number } }>(
        ownerDb,
        sql`entity_id = ${found.id}`,
      );
      expect(audit.map((row) => [row.action, row.new_values.total_students])).toEqual([
        ['result_publication.published', 3],
      ]);

      await drain();
      const notices = (await inboxOf(parentToken)).filter(
        (notice) => notice.title === 'Exam result published',
      );
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        category: 4,
        body: 'Term 1: the result is out.',
        target: expect.objectContaining({ type: 5, id: found.id }),
      });
    });

    it('keeps the frozen result when the grade bands change afterwards, while the live view follows them', async () => {
      const created = (await readyToPublish()).body.data as unknown as {
        id: string;
        version: number;
      };
      const found = await published();
      succeeded(
        await api('patch', `/v1/grade-bands/${created.id}`, owner.token, {
          version: created.version,
          name: 'Top',
        }),
        200,
        'band renamed',
      );
      expect((await frozen(found.id))[0]).toMatchObject({ grade_name: 'A' });
      expect((await live()).students.find((s) => s.firstName === 'Asha')).toMatchObject({
        gradeName: 'Top',
      });
    });

    it('is 409 ALREADY_PUBLISHED for a second publication of the section, and one of two at once wins', async () => {
      await readyToPublish();
      const [one, two] = await Promise.all([
        publish({ sectionId: sectionA }),
        publish({ sectionId: sectionA }, firstAdmin.token),
      ]);
      expect([one.status, two.status].toSorted()).toEqual([201, 409]);
      expect([one, two].find((res) => res.status === 409)!.body.code).toBe('ALREADY_PUBLISHED');
      expect(await publicationRows()).toHaveLength(1);
      const again = await publish({ sectionId: sectionA });
      expect([again.status, again.body.code]).toEqual([409, 'ALREADY_PUBLISHED']);
    });

    it('shows the publication in the preview, first among the blockers', async () => {
      await readyToPublish();
      const found = await published();
      const previewed = await shown();
      expect(previewed.publication).toEqual({ id: found.id, publishedAt: found.publishedAt });
      expect(previewed.blockers).toEqual([{ code: 'ALREADY_PUBLISHED' }]);
    });

    it('is for an Owner or an Admin of the Institution only, and 404 beyond their reach', async () => {
      await readyToPublish();
      expect((await publish({ sectionId: sectionA }, annaToken)).status).toBe(403);
      expect((await publish({ sectionId: sectionA }, parentToken)).status).toBe(403);
      expect((await publish({ sectionId: sectionA }, secondAdmin.token)).status).toBe(404);
      expect((await publish({ sectionId: sectionA }, owner.token, missing)).status).toBe(404);
      expect((await publish({ sectionId: missing })).status).toBe(404);
      const none = await publish({});
      expect([none.status, none.body.code]).toEqual([400, 'VALIDATION_FAILED']);
      expect(await publicationRows()).toEqual([]);
    });
  });

  describe('EXM-22 withdraw', () => {
    it('withdraws with a reason, audited, and lets the section be published again as a new publication', async () => {
      await readyToPublish();
      const initial = await published();
      const res = await withdraw(initial.id, { reason: 'A mark was wrong' });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        id: initial.id,
        publicationStatus: 0,
        withdrawReason: 'A mark was wrong',
      });
      expect((res.body.data as unknown as Publication).withdrawnAt).not.toBeNull();
      const audit = await readAuditRows<{
        action: string;
        old_values: { publication_status: number } | null;
        new_values: { publication_status: number; withdraw_reason: string | null };
      }>(ownerDb, sql`entity_id = ${initial.id} and action = 'result_publication.withdrawn'`);
      expect(audit).toHaveLength(1);
      expect(audit[0]!.old_values).toMatchObject({ publication_status: 1 });
      expect(audit[0]!.new_values).toMatchObject({
        publication_status: 0,
        withdraw_reason: 'A mark was wrong',
      });

      expect((await shown()).publication).toBeNull();
      const second = await published();
      expect(second.id).not.toBe(initial.id);
      expect((await publicationRows()).map((row) => row.publication_status)).toEqual([0, 1]);
      // The withdrawn publication keeps its frozen results as history.
      expect(await frozen(initial.id)).toHaveLength(3);
      expect(await frozen(second.id)).toHaveLength(3);
    });

    it('is 409 INVALID_STATE for a result already withdrawn', async () => {
      await readyToPublish();
      const found = await published();
      succeeded(await withdraw(found.id, { reason: 'Wrong marks' }), 200, 'withdraw');
      const again = await withdraw(found.id, { reason: 'Again' });
      expect([again.status, again.body.code]).toEqual([409, 'INVALID_STATE']);
    });

    it('needs a reason of 1 to 500 characters', async () => {
      await readyToPublish();
      const found = await published();
      for (const reason of [undefined, '', '   ', 'x'.repeat(501), 7]) {
        const res = await withdraw(found.id, reason === undefined ? {} : { reason });
        expect([res.status, res.body.code]).toEqual([400, 'VALIDATION_FAILED']);
      }
      expect((await publicationRows())[0]!.publication_status).toBe(1);
      expect((await withdraw(found.id, { reason: 'x'.repeat(500) })).status).toBe(200);
    });

    it('is for an Owner or an Admin of the Institution only, and 404 beyond their reach', async () => {
      await readyToPublish();
      const found = await published();
      expect((await withdraw(found.id, { reason: 'Wrong' }, annaToken)).status).toBe(403);
      expect((await withdraw(found.id, { reason: 'Wrong' }, parentToken)).status).toBe(403);
      expect((await withdraw(found.id, { reason: 'Wrong' }, secondAdmin.token)).status).toBe(404);
      expect((await withdraw(missing, { reason: 'Wrong' })).status).toBe(404);
      expect((await withdraw(found.id, { reason: 'Wrong' }, firstAdmin.token)).status).toBe(200);
    });
  });

  describe('EXM-23 a student’s results', () => {
    it('shows a parent nothing until the result is published, and an admin the live marks', async () => {
      await markEverything();
      expect(await cards(pupils.asha, parentToken)).toEqual([]);
      const [card] = await cards(pupils.asha, owner.token);
      expect(card).toMatchObject({
        exam: { name: 'Term 1', examType: 2 },
        publishedAt: null,
        totalObtained: 135.5,
        totalMax: 150,
        percentage: 90.33,
        gradeName: null,
        isPassed: true,
      });
      expect(card!.subjects).toEqual([
        {
          subject: 'Mathematics',
          maxMarks: 100,
          passingMarks: 35,
          obtainedMarks: 90.5,
          isAbsent: false,
          verifiedBy: null,
        },
        {
          subject: 'Science',
          maxMarks: 50,
          passingMarks: 20,
          obtainedMarks: 45,
          isAbsent: false,
          verifiedBy: null,
        },
      ]);
    });

    it('shows a parent the published result of their own child as frozen, without remarks', async () => {
      await readyToPublish();
      await published();
      const res = await cardsOf(pupils.asha, parentToken);
      const [card] = (
        succeeded(res, 200, 'parent results').body.data as unknown as { results: StudentCard[] }
      ).results;
      expect(card).toMatchObject({
        exam: { name: 'Term 1' },
        totalObtained: 135.5,
        totalMax: 150,
        percentage: 90.33,
        gradeName: 'A',
        isPassed: true,
      });
      expect(typeof card!.publishedAt).toBe('string');
      expect(
        card!.subjects.map((s) => [s.subject, s.obtainedMarks, s.verifiedBy !== null]),
      ).toEqual([
        ['Mathematics', 90.5, true],
        ['Science', 45, true],
      ]);
      expect(JSON.stringify(res.body)).not.toContain('Well done');
      expect(await cards(pupils.asha, owner.token)).toEqual([card]);
    });

    it('shows an Absent paper as such and a failed result as failed', async () => {
      await readyToPublish();
      await published();
      const [card] = await cards(pupils.bala, owner.token);
      expect(card).toMatchObject({
        totalObtained: 30,
        percentage: 20,
        gradeName: null,
        isPassed: false,
      });
      expect(card!.subjects[0]).toMatchObject({ obtainedMarks: null, isAbsent: true });
    });

    it('keeps the frozen result whatever the grade bands become', async () => {
      await readyToPublish();
      await published();
      const bands = succeeded(
        await api('get', `/v1/grade-bands?institutionId=${first}`, owner.token),
        200,
        'bands',
      ).body.data as unknown as { id: string; version: number }[];
      succeeded(
        await api('patch', `/v1/grade-bands/${bands[0]!.id}`, owner.token, {
          version: bands[0]!.version,
          name: 'Top',
        }),
        200,
        'rename band',
      );
      expect((await cards(pupils.asha, parentToken))[0]!.gradeName).toBe('A');
    });

    it('takes a withdrawn result from the parent at once, and shows it to staff as live', async () => {
      await readyToPublish();
      const found = await published();
      succeeded(await withdraw(found.id, { reason: 'Wrong marks' }), 200, 'withdraw');
      expect(await cards(pupils.asha, parentToken)).toEqual([]);
      expect((await cards(pupils.asha, owner.token))[0]!.publishedAt).toBeNull();
      await published();
      expect((await cards(pupils.asha, parentToken))[0]!.publishedAt).not.toBeNull();
    });

    it('is 404 for a parent asking after a child who is not theirs, and 403 for a blocked child', async () => {
      await readyToPublish();
      await published();
      expect((await cardsOf(pupils.bala, parentToken)).status).toBe(404);
      succeeded(
        await api('post', `/v1/students/${pupils.asha}/block`, owner.token, {}),
        200,
        'block',
      );
      const refused = await cardsOf(pupils.asha, parentToken);
      expect([refused.status, refused.body.code]).toEqual([403, 'CHILD_ACCESS_BLOCKED']);
      succeeded(
        await api('post', `/v1/students/${pupils.asha}/unblock`, owner.token, {}),
        200,
        'unblock',
      );
      expect((await cardsOf(pupils.asha, parentToken)).status).toBe(200);
    });

    it('lets a teacher read a student of their own section, and no other', async () => {
      await markEverything();
      expect((await cards(pupils.asha, annaToken))[0]!.totalObtained).toBe(135.5);
      for (const [token, student] of [
        [annaToken, pupils.chitra],
        [benToken, pupils.asha],
      ] as const) {
        const refused = await cardsOf(student, token);
        expect([refused.status, refused.body.code]).toEqual([403, 'NOT_ASSIGNED']);
      }
    });

    it('is 404 for another Institution’s admin, an unknown student and a year that is not the school’s', async () => {
      await markEverything();
      expect((await cardsOf(pupils.asha, secondAdmin.token)).status).toBe(404);
      expect((await cardsOf(missing, owner.token)).status).toBe(404);
      expect((await cardsOf(pupils.asha, owner.token, `?academicYearId=${missing}`)).status).toBe(
        404,
      );
      expect((await cardsOf(pupils.asha, owner.token, `?academicYearId=${otherYear}`)).status).toBe(
        404,
      );
      expect((await cardsOf(pupils.asha, owner.token, '?academicYearId=x')).status).toBe(400);
    });

    it('offers a parent every year of the child’s Institution, so they can go back through them', async () => {
      const earlier = await kit.year(owner.token, first, {
        name: '2025-2026',
        startDate: '2025-06-01',
        endDate: '2026-03-31',
      });
      try {
        const offered = await yearsOf(pupils.asha, parentToken);
        expect(offered.map((year) => [year.name, year.isCurrent])).toEqual([
          ['2026-2027', true],
          ['2025-2026', false],
        ]);
        // Each offered year can be read, and a year with no enrolment has no result.
        for (const year of offered) {
          expect(
            (await cardsOf(pupils.asha, parentToken, `?academicYearId=${year.id}`)).status,
          ).toBe(200);
        }
        expect(await cards(pupils.asha, parentToken, `?academicYearId=${earlier}`)).toEqual([]);
        // The staff are offered the same years, and a year of another Institution is still 404.
        expect(await yearsOf(pupils.asha, owner.token, `?academicYearId=${earlier}`)).toEqual(
          offered,
        );
        expect(
          (await cardsOf(pupils.asha, parentToken, `?academicYearId=${otherYear}`)).status,
        ).toBe(404);
      } finally {
        succeeded(await api('delete', `/v1/academic-years/${earlier}`, owner.token), 200, 'delete');
      }
    });

    it('answers the same for the current year named or left out', async () => {
      await markEverything();
      const implied = succeeded(await cardsOf(pupils.asha, owner.token), 200, 'implied').body
        .data as unknown as { academicYearId: string };
      expect(
        await cards(pupils.asha, owner.token, `?academicYearId=${implied.academicYearId}`),
      ).toEqual(await cards(pupils.asha, owner.token));
    });

    it('lets a parent’s database role read only their child’s published rows', async () => {
      await readyToPublish();
      const found = await published();
      const readAs = (childIds: string[]) =>
        database.transaction(
          { societyId, institutionIds: [], roleCode: 5, personId: owner.person, childIds },
          async (tx) =>
            Number(
              (
                await sql<{ n: string }>`
                  select (select count(*) from published_results where result_publication_id = ${found.id})
                    + (select count(*) from result_publications where id = ${found.id}) as n`.execute(
                  tx,
                )
              ).rows[0]!.n,
            ),
        );
      expect(await readAs([pupils.asha])).toBe(2);
      expect(await readAs([pupils.chitra])).toBe(0);
      expect(await readAs([])).toBe(0);
      succeeded(await withdraw(found.id, { reason: 'Wrong marks' }), 200, 'withdraw');
      expect(await readAs([pupils.asha])).toBe(0);
    });
  });

  describe('the tables', () => {
    it.each([
      [
        'more passed students than students',
        sql`total_students, passed_students`,
        () => sql`1, 2`,
        /ck_result_publications_counts/,
      ],
      [
        'a negative count',
        sql`total_students, passed_students`,
        () => sql`-1, 0`,
        /ck_result_publications_counts/,
      ],
      [
        'an average above 100',
        sql`total_students, passed_students, class_average_percentage`,
        () => sql`1, 1, 100.01`,
        /ck_result_publications_average/,
      ],
      [
        'a status that is not one',
        sql`total_students, passed_students, publication_status`,
        () => sql`1, 1, 2`,
        /ck_result_publications_status/,
      ],
      [
        'a Withdrawn result with no stamp',
        sql`total_students, passed_students, publication_status`,
        () => sql`1, 1, 0`,
        /ck_result_publications_withdrawn/,
      ],
      [
        'a Published result with a stamp',
        sql`total_students, passed_students, withdrawn_at, withdrawn_by, withdraw_reason`,
        () => sql`1, 1, ${stamp()}`,
        /ck_result_publications_withdrawn/,
      ],
      [
        'a Withdrawn result with a blank reason',
        sql`total_students, passed_students, publication_status, withdrawn_at, withdrawn_by, withdraw_reason`,
        () => sql`1, 1, 0, now(), ${owner.person}::uuid, '  '`,
        /ck_result_publications_reason/,
      ],
    ])('refuses %s', async (_label, columns, values, constraint) => {
      await expect(rawPublication(columns, values())).rejects.toThrow(constraint);
    });

    it('holds one live publication of a section, and any number of withdrawn ones', async () => {
      await rawPublication(sql`total_students, passed_students`, sql`1, 1`);
      await expect(rawPublication(sql`total_students, passed_students`, sql`1, 1`)).rejects.toThrow(
        /uq_result_publications_live/,
      );
      for (let n = 0; n < 2; n++) {
        await rawPublication(
          sql`total_students, passed_students, publication_status, withdrawn_at, withdrawn_by, withdraw_reason`,
          sql`1, 1, 0, ${stamp()}`,
        );
      }
      expect((await publicationRows()).map((row) => row.publication_status)).toEqual([1, 0, 0]);
    });

    it('refuses a section of another Institution', async () => {
      await expect(
        asApp((tx) =>
          sql`insert into result_publications (society_id, institution_id, academic_year_id, exam_id, section_id,
                published_by, total_students, passed_students)
              values (${societyId}, ${first},
                (select academic_year_id from exams where id = ${examId}), ${examId}, ${secondSection},
                ${owner.person}, 1, 1)`.execute(tx),
        ),
      ).rejects.toThrow(/fk_result_publications_section/);
    });

    it('freezes a result for a student of its own Institution', async () => {
      await expect(rawFrozen(enrolments.asha)).resolves.toBeDefined();
    });

    it('refuses the frozen result of another Institution’s enrolment', async () => {
      await expect(rawFrozen(secondEnrolment)).rejects.toThrow(/fk_published_results_enrolment/);
    });

    it.each([
      ['a negative total', { totalObtained: -1 }],
      ['no maximum', { totalMax: 0 }],
      ['a percentage above 100', { percentage: 100.01 }],
    ])('refuses a frozen result with %s', async (_label, over) => {
      await expect(rawFrozen(enrolments.asha, over)).rejects.toThrow(/ck_published_results_totals/);
    });

    it('refuses subject results that are not a list', async () => {
      await expect(rawFrozen(enrolments.asha, { subjects: '{}' })).rejects.toThrow(
        /ck_published_results_subjects/,
      );
    });

    it('lets the app role withdraw a publication and nothing else of it (42501)', async () => {
      await readyToPublish();
      const found = await published();
      for (const column of [
        sql`total_students = 9`,
        sql`passed_students = 0`,
        sql`class_average_percentage = 1`,
        sql`published_at = now()`,
        sql`published_by = ${owner.person}::uuid`,
        sql`section_id = ${sectionB}`,
        sql`exam_id = ${examId}`,
      ]) {
        await expect(
          asApp((tx) =>
            sql`update result_publications set ${column} where id = ${found.id}`.execute(tx),
          ),
        ).rejects.toMatchObject({ code: '42501' });
      }
      succeeded(await withdraw(found.id, { reason: 'Wrong marks' }), 200, 'withdraw');
      expect((await publicationRows()).map((row) => row.publication_status)).toEqual([0]);
    });

    it('never deletes a publication or a frozen result, and never changes a frozen result', async () => {
      await readyToPublish();
      const found = await published();
      await expect(
        asApp((tx) => sql`delete from result_publications where id = ${found.id}`.execute(tx)),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asApp((tx) =>
          sql`delete from published_results where result_publication_id = ${found.id}`.execute(tx),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asApp((tx) =>
          sql`update published_results set grade_name = 'Z' where result_publication_id = ${found.id}`.execute(
            tx,
          ),
        ),
      ).rejects.toMatchObject({ code: '42501' });
      expect((await frozen(found.id))[0]).toMatchObject({ grade_name: 'A' });
    });

    it('hides a publication and its results from another Institution’s admins', async () => {
      await readyToPublish();
      const found = await published();
      const seen = await database.transaction(
        { societyId, institutionIds: [], roleCode: 3, personId: secondAdmin.person },
        async (tx) =>
          (
            await sql<{ n: string }>`
              select (select count(*) from result_publications where id = ${found.id})
                + (select count(*) from published_results where result_publication_id = ${found.id}) as n`.execute(
              tx,
            )
          ).rows[0]!.n,
      );
      expect(Number(seen)).toBe(0);
    });
  });
});
