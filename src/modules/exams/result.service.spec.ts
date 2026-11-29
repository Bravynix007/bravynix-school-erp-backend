import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import type { DatabaseService, TenantContext, Tx } from '../../platform/database/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';
import type { TeachingStaff } from '../academic-setup/index.js';
import type { ExamPaperService } from './exam-paper.service.js';
import type { ExamRow } from './exam.repository.js';
import type {
  ResultPublicationRepository,
  ResultPublicationRow,
} from './result-publication.repository.js';
import type { SectionResult, SectionResults } from './result-section.js';
import { ResultService } from './result.service.js';

const principal = (roleCode: number) =>
  ({ personId: 'person-1', roleCode, societyId: 'society-1' }) as Principal;
const tenant = { institutionIds: ['inst-1'] } as TenantContext;
const context: InstitutionContext = { institutionId: 'inst-1', societyId: 'society-1', tenant };
const exam = { id: 'exam-1', name: 'Term 1', exam_type: 2 } as ExamRow;
const result: SectionResult = {
  papers: [
    {
      id: 'paper-1',
      subjectId: 'subject-1',
      subjectName: 'Mathematics',
      examDate: '2026-08-10',
      maxMarks: 100,
      passingMarks: 35,
      sheetStatus: 1,
      lockedBy: null,
    },
  ],
  students: [],
  bandCount: 0,
};

function build(overrides: { own?: string[]; live?: ResultPublicationRow } = {}) {
  const tx = {} as Tx;
  const of = vi.fn<SectionResults['of']>().mockResolvedValue(result);
  const examOf = vi.fn<SectionResults['examOf']>().mockResolvedValue(exam);
  const findLive = vi
    .fn<ResultPublicationRepository['findLive']>()
    .mockResolvedValue(overrides.live);
  const ownSectionIds = vi
    .fn<TeachingStaff['ownSectionIds']>()
    .mockResolvedValue(new Set(overrides.own ?? ['section-1']));
  const service = new ResultService(
    {
      transaction: (_tenant: TenantContext, work: (tx: Tx) => unknown) => work(tx),
    } as unknown as DatabaseService,
    { findLive } as unknown as ResultPublicationRepository,
    { of, examOf } as unknown as SectionResults,
    { ownSectionIds } as unknown as TeachingStaff,
    {
      contextOfExam: vi.fn<ExamPaperService['contextOfExam']>().mockResolvedValue(context),
    } as unknown as ExamPaperService,
  );
  return { service, of, examOf, findLive, ownSectionIds };
}

describe('ResultService.read', () => {
  it('shows an admin the section’s results, asking for the Institution’s bands', async () => {
    const t = build();
    const shown = await t.service.read(principal(3), 'exam-1', { sectionId: 'section-1' });
    expect(t.examOf).toHaveBeenCalledWith(expect.anything(), 'exam-1', 'section-1', 'inst-1');
    expect(t.of).toHaveBeenCalledWith(expect.anything(), 'exam-1', 'section-1', 'inst-1');
    expect(t.ownSectionIds).not.toHaveBeenCalled();
    expect(shown.exam).toEqual({ id: 'exam-1', name: 'Term 1', examType: 2 });
    expect(shown.papers).toHaveLength(1);
  });

  it('lets a teacher read a section they lead or teach', async () => {
    const t = build();
    await t.service.read(principal(4), 'exam-1', { sectionId: 'section-1' });
    expect(t.ownSectionIds).toHaveBeenCalledWith(expect.anything(), 'person-1', 'inst-1');
    expect(t.of).toHaveBeenCalled();
  });

  it('refuses a teacher another section with 403 NOT_ASSIGNED, reading nothing', async () => {
    const t = build({ own: ['section-2'] });
    await expect(
      t.service.read(principal(4), 'exam-1', { sectionId: 'section-1' }),
    ).rejects.toMatchObject({ code: 'NOT_ASSIGNED' });
    expect(t.of).not.toHaveBeenCalled();
  });

  it('reads nothing of an exam or section that is not the caller’s', async () => {
    const t = build();
    t.examOf.mockRejectedValue(AppException.notFound());
    await expect(
      t.service.read(principal(3), 'exam-1', { sectionId: 'section-1' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(t.of).not.toHaveBeenCalled();
  });
});

describe('ResultService.preview', () => {
  it('counts the students and names what blocks publishing', async () => {
    const t = build();
    const shown = await t.service.preview(principal(3), 'exam-1', { sectionId: 'section-1' });
    expect(t.findLive).toHaveBeenCalledWith(expect.anything(), 'exam-1', 'section-1');
    expect(shown).toMatchObject({
      examId: 'exam-1',
      sectionId: 'section-1',
      totalStudents: 0,
      publication: null,
      blockers: [
        expect.objectContaining({ code: 'SHEETS_NOT_LOCKED' }),
        { code: 'NO_GRADE_BANDS' },
      ],
    });
  });

  it('shows the live publication of the section', async () => {
    const t = build({
      live: {
        id: 'publication-1',
        published_at: new Date('2026-09-01T05:00:00.000Z'),
      } as ResultPublicationRow,
    });
    const shown = await t.service.preview(principal(3), 'exam-1', { sectionId: 'section-1' });
    expect(shown.publication).toEqual({
      id: 'publication-1',
      publishedAt: '2026-09-01T05:00:00.000Z',
    });
    expect(shown.blockers[0]).toEqual({ code: 'ALREADY_PUBLISHED' });
  });
});
