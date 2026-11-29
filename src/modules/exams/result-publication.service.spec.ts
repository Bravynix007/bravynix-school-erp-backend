import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { DatabaseService, TenantContext, Tx } from '../../platform/database/index.js';
import type { PersonDirectory } from '../../platform/identity/index.js';
import type { InstitutionContext, ScopeService } from '../../platform/tenancy/index.js';
import type { ExamPaperService } from './exam-paper.service.js';
import type { ExamRow } from './exam.repository.js';
import type { ResultPublicationNotifier } from './result-publication.notifier.js';
import type {
  NewPublishedResult,
  ResultPublicationRepository,
  ResultPublicationRow,
} from './result-publication.repository.js';
import { ResultPublicationService } from './result-publication.service.js';
import type { SectionResult, SectionResults, SectionStudent } from './result-section.js';

const admin = { personId: 'person-1', roleCode: 3, societyId: 'society-1' } as Principal;
const tenant = { institutionIds: ['inst-1'] } as TenantContext;
const context: InstitutionContext = { institutionId: 'inst-1', societyId: 'society-1', tenant };
const exam = {
  id: 'exam-1',
  society_id: 'society-1',
  institution_id: 'inst-1',
  academic_year_id: 'year-1',
} as ExamRow;
const stored = {
  id: 'publication-1',
  society_id: 'society-1',
  institution_id: 'inst-1',
  exam_id: 'exam-1',
  section_id: 'section-1',
  publication_status: 1,
  published_at: new Date('2026-09-01T05:00:00.000Z'),
  total_students: 2,
  passed_students: 1,
  class_average_percentage: '55.00',
  withdrawn_at: null,
  withdraw_reason: null,
} as ResultPublicationRow;
const paper = (id: string, status: number | null, lockedBy: string | null, day: string) => ({
  id,
  subjectId: `s-${id}`,
  subjectName: id === 'maths' ? 'Mathematics' : 'Science',
  examDate: day,
  maxMarks: 100,
  passingMarks: 35,
  sheetStatus: status,
  lockedBy,
});
const pupil = (id: string, percentage: number | null, isPassed: boolean | null) =>
  ({
    studentEnrolmentId: `e-${id}`,
    studentId: `s-${id}`,
    marks:
      percentage === null
        ? []
        : [{ examPaperId: 'maths', isAbsent: false, obtainedMarks: percentage }],
    totalObtained: percentage ?? 0,
    totalMax: percentage === null ? 0 : 100,
    percentage,
    gradeName: percentage === null ? null : 'B',
    isPassed,
  }) as unknown as SectionStudent;
const ready: SectionResult = {
  papers: [
    paper('maths', 3, 'verifier-1', '2026-08-10'),
    paper('science', 3, 'verifier-1', '2026-08-12'),
  ],
  students: [pupil('1', 80, true), pupil('2', 30, false), pupil('3', null, null)],
  bandCount: 2,
};

function build(
  options: {
    result?: SectionResult;
    live?: ResultPublicationRow;
    current?: ResultPublicationRow;
  } = {},
) {
  const tx = {} as Tx;
  const rows: NewPublishedResult[] = [];
  const inserted: unknown[] = [];
  const insert = vi.fn<ResultPublicationRepository['insert']>((_tx, values) => {
    inserted.push(values);
    return Promise.resolve(stored);
  });
  const insertResults = vi.fn<ResultPublicationRepository['insertResults']>((_tx, values) => {
    rows.push(...values);
    return Promise.resolve();
  });
  const withdraw = vi.fn<ResultPublicationRepository['withdraw']>().mockResolvedValue({
    ...stored,
    publication_status: 0,
    withdrawn_at: new Date('2026-09-02T05:00:00.000Z'),
    withdraw_reason: 'Wrong marks',
  });
  const publications = {
    find: vi
      .fn<ResultPublicationRepository['find']>()
      .mockResolvedValue('current' in options ? options.current : stored),
    findLive: vi.fn<ResultPublicationRepository['findLive']>().mockResolvedValue(options.live),
    insert,
    insertResults,
    withdraw,
  };
  const examOf = vi.fn<SectionResults['examOf']>().mockResolvedValue(exam);
  const published = vi.fn<ResultPublicationNotifier['published']>().mockResolvedValue();
  const record = vi.fn<AuditService['record']>().mockResolvedValue('audit-1');
  const service = new ResultPublicationService(
    {
      transaction: (_tenant: TenantContext, work: (tx: Tx) => unknown) => work(tx),
    } as unknown as DatabaseService,
    publications as unknown as ResultPublicationRepository,
    {
      of: vi.fn<SectionResults['of']>().mockResolvedValue(options.result ?? ready),
      examOf,
    } as unknown as SectionResults,
    { published } as unknown as ResultPublicationNotifier,
    {
      contextOfExam: vi.fn<ExamPaperService['contextOfExam']>().mockResolvedValue(context),
    } as unknown as ExamPaperService,
    {
      forPrincipal: vi.fn<ScopeService['forPrincipal']>().mockResolvedValue({ tenant } as never),
      requireInstitution: vi.fn<ScopeService['requireInstitution']>().mockResolvedValue(context),
    } as unknown as ScopeService,
    {
      describe: vi
        .fn<PersonDirectory['describe']>()
        .mockResolvedValue(
          new Map([
            ['verifier-1', { id: 'verifier-1', displayName: 'R. Nair', roleName: 'Admin' }],
          ]),
        ),
    } as unknown as PersonDirectory,
    new FixedClock('2026-09-02T05:00:00.000Z'),
    { record } as unknown as AuditService,
  );
  return { service, publications, examOf, published, record, inserted, rows };
}

describe('ResultPublicationService.publish', () => {
  it('freezes the result of each student with a mark, with the grade and the names of the verifiers', async () => {
    const t = build();
    const shown = await t.service.publish(admin, 'exam-1', { sectionId: 'section-1' });
    expect(t.examOf).toHaveBeenCalledWith(expect.anything(), 'exam-1', 'section-1', 'inst-1', true);
    expect(t.inserted[0]).toMatchObject({
      created_by: 'person-1',
      published_by: 'person-1',
      exam_id: 'exam-1',
      section_id: 'section-1',
      academic_year_id: 'year-1',
      total_students: 2,
      passed_students: 1,
      class_average_percentage: 55,
    });
    expect(t.rows).toHaveLength(2);
    expect(t.rows[0]).toMatchObject({
      result_publication_id: 'publication-1',
      student_enrolment_id: 'e-1',
      total_obtained: 80,
      total_max: 100,
      percentage: 80,
      grade_name: 'B',
      is_passed: true,
    });
    expect(JSON.parse(t.rows[0]!.subject_results as string)).toEqual([
      {
        subject: 'Mathematics',
        max: 100,
        pass: 35,
        obtained: 80,
        absent: false,
        verified_by: 'R. Nair',
      },
    ]);
    expect(t.rows[1]).toMatchObject({ student_enrolment_id: 'e-2', is_passed: false });
    expect(shown).toMatchObject({
      id: 'publication-1',
      examId: 'exam-1',
      totalStudents: 2,
      passedStudents: 1,
      classAveragePercentage: 55,
    });
  });

  it('audits the publication and tells the guardians of the published students, from the last paper day', async () => {
    const t = build();
    await t.service.publish(admin, 'exam-1', { sectionId: 'section-1' });
    expect(t.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'result_publication.published',
        entityType: 'result_publication',
        entityId: 'publication-1',
        institutionId: 'inst-1',
        after: expect.objectContaining({ total_students: 2 }),
      }),
    );
    expect(t.published).toHaveBeenCalledWith(
      expect.anything(),
      exam,
      stored,
      new Set(['s-1', 's-2']),
      ['2026-08-10', '2026-08-12'],
      'person-1',
    );
  });

  it('is 409 ALREADY_PUBLISHED while the section has a live publication, writing nothing', async () => {
    const t = build({ live: stored });
    await expect(
      t.service.publish(admin, 'exam-1', { sectionId: 'section-1' }),
    ).rejects.toMatchObject({ status: 409, code: 'ALREADY_PUBLISHED' });
    expect(t.publications.insert).not.toHaveBeenCalled();
  });

  it('is 409 ALREADY_PUBLISHED when another publication wins the race to the unique index', async () => {
    const t = build();
    t.publications.insert.mockRejectedValue(
      Object.assign(new Error('duplicate'), {
        code: '23505',
        constraint: 'uq_result_publications_live',
      }),
    );
    await expect(
      t.service.publish(admin, 'exam-1', { sectionId: 'section-1' }),
    ).rejects.toMatchObject({ status: 409, code: 'ALREADY_PUBLISHED' });
  });

  it('names the papers still open in 422 SHEETS_NOT_LOCKED, writing nothing', async () => {
    const t = build({
      result: {
        ...ready,
        papers: [
          paper('maths', 3, 'verifier-1', '2026-08-10'),
          paper('science', 2, null, '2026-08-12'),
        ],
      },
    });
    await expect(
      t.service.publish(admin, 'exam-1', { sectionId: 'section-1' }),
    ).rejects.toMatchObject({
      status: 422,
      code: 'SHEETS_NOT_LOCKED',
      options: {
        details: { papers: [{ examPaperId: 'science', subject: 'Science', sheetStatus: 2 }] },
      },
    });
    expect(t.publications.insert).not.toHaveBeenCalled();
    expect(t.published).not.toHaveBeenCalled();
  });

  it.each([
    ['NO_PAPERS', { ...ready, papers: [], students: [] }],
    ['NO_GRADE_BANDS', { ...ready, bandCount: 0 }],
  ])('is 422 %s, writing nothing', async (code, result) => {
    const t = build({ result });
    await expect(
      t.service.publish(admin, 'exam-1', { sectionId: 'section-1' }),
    ).rejects.toMatchObject({ status: 422, code });
    expect(t.publications.insert).not.toHaveBeenCalled();
  });

  it('publishes a section with no student marked as an empty result without telling anyone', async () => {
    const t = build({ result: { ...ready, students: [pupil('3', null, null)] } });
    await t.service.publish(admin, 'exam-1', { sectionId: 'section-1' });
    expect(t.inserted[0]).toMatchObject({
      total_students: 0,
      passed_students: 0,
      class_average_percentage: null,
    });
    expect(t.publications.insertResults).toHaveBeenCalledWith(expect.anything(), []);
  });

  it('reads nothing of an exam or section that is not the caller’s', async () => {
    const t = build();
    t.examOf.mockRejectedValue(AppException.notFound());
    await expect(
      t.service.publish(admin, 'exam-1', { sectionId: 'section-1' }),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('ResultPublicationService.withdraw', () => {
  it('withdraws a Published result with the reason and the time, audited with before and after', async () => {
    const t = build();
    const shown = await t.service.withdraw(admin, 'publication-1', { reason: 'Wrong marks' });
    expect(t.publications.find).toHaveBeenLastCalledWith(expect.anything(), 'publication-1', true);
    expect(t.publications.withdraw).toHaveBeenCalledWith(expect.anything(), 'publication-1', {
      withdrawnAt: new Date('2026-09-02T05:00:00.000Z'),
      withdrawnBy: 'person-1',
      reason: 'Wrong marks',
    });
    expect(t.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'result_publication.withdrawn',
        entityId: 'publication-1',
        before: expect.objectContaining({ publication_status: 1, withdraw_reason: null }),
        after: expect.objectContaining({ publication_status: 0, withdraw_reason: 'Wrong marks' }),
      }),
    );
    expect(shown).toMatchObject({
      publicationStatus: 0,
      withdrawnAt: '2026-09-02T05:00:00.000Z',
      withdrawReason: 'Wrong marks',
    });
  });

  it('is 409 INVALID_STATE for a publication already withdrawn, changing nothing', async () => {
    const t = build({ current: { ...stored, publication_status: 0 } });
    await expect(
      t.service.withdraw(admin, 'publication-1', { reason: 'Again' }),
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_STATE' });
    expect(t.publications.withdraw).not.toHaveBeenCalled();
  });

  it('is 404 for a publication that is not there', async () => {
    const t = build({ current: undefined });
    await expect(
      t.service.withdraw(admin, 'publication-1', { reason: 'Wrong marks' }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
