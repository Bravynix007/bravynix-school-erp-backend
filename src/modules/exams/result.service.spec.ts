import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { DatabaseService, TenantContext, Tx } from '../../platform/database/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';
import type { SectionDirectory, TeachingStaff } from '../academic-setup/index.js';
import type { ExamPaperService } from './exam-paper.service.js';
import type { ExamRepository, ExamRow } from './exam.repository.js';
import type { SectionResult, SectionResults } from './result-section.js';
import { ResultService } from './result.service.js';

const principal = (roleCode: number) =>
  ({ personId: 'person-1', roleCode, societyId: 'society-1' }) as Principal;
const tenant = { institutionIds: ['inst-1'] } as TenantContext;
const context: InstitutionContext = { institutionId: 'inst-1', societyId: 'society-1', tenant };
const exam = {
  id: 'exam-1',
  name: 'Term 1',
  exam_type: 2,
  status: 1,
  institution_id: 'inst-1',
} as ExamRow;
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
    },
  ],
  students: [],
  bandCount: 0,
};

function build(
  overrides: { exam?: ExamRow | undefined; institutionId?: string; own?: string[] } = {},
) {
  const tx = {} as Tx;
  const of = vi.fn<SectionResults['of']>().mockResolvedValue(result);
  const ownSectionIds = vi
    .fn<TeachingStaff['ownSectionIds']>()
    .mockResolvedValue(new Set(overrides.own ?? ['section-1']));
  const service = new ResultService(
    {
      transaction: (_tenant: TenantContext, work: (tx: Tx) => unknown) => work(tx),
    } as unknown as DatabaseService,
    {
      find: vi
        .fn<ExamRepository['find']>()
        .mockResolvedValue('exam' in overrides ? overrides.exam : exam),
    } as unknown as ExamRepository,
    { of } as unknown as SectionResults,
    {
      placeOf: vi.fn<SectionDirectory['placeOf']>().mockResolvedValue({
        institutionId: overrides.institutionId ?? 'inst-1',
      } as Awaited<ReturnType<SectionDirectory['placeOf']>>),
    } as unknown as SectionDirectory,
    { ownSectionIds } as unknown as TeachingStaff,
    {
      contextOfExam: vi.fn<ExamPaperService['contextOfExam']>().mockResolvedValue(context),
    } as unknown as ExamPaperService,
  );
  return { service, of, ownSectionIds };
}

describe('ResultService.read', () => {
  it('shows an admin the section’s results, asking for the Institution’s bands', async () => {
    const t = build();
    const shown = await t.service.read(principal(3), 'exam-1', { sectionId: 'section-1' });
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

  it.each([
    ['a removed exam', { exam: { ...exam, status: 0 } }],
    ['an exam that is not there', { exam: undefined }],
    ['an exam of another Institution', { exam: { ...exam, institution_id: 'inst-2' } }],
    ['a section of another Institution', { institutionId: 'inst-2' }],
  ])('is 404 for %s', async (_name, overrides) => {
    const t = build(overrides);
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
    expect(shown).toMatchObject({
      examId: 'exam-1',
      sectionId: 'section-1',
      totalStudents: 0,
      blockers: [
        expect.objectContaining({ code: 'SHEETS_NOT_LOCKED' }),
        { code: 'NO_GRADE_BANDS' },
      ],
    });
  });
});
