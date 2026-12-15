import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import type { DatabaseService, TenantContext, Tx } from '../../platform/database/index.js';
import type { PersonDirectory } from '../../platform/identity/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';
import type { AcademicYearDirectory } from '../academic-setup/index.js';
import type { ExamRepository, ExamRow } from './exam.repository.js';
import type { MarksSheetRepository } from './marks-sheet.repository.js';
import type {
  PublishedCardRow,
  ResultPublicationRepository,
} from './result-publication.repository.js';
import type { SectionResult, SectionResults } from './result-section.js';
import type { StudentResultAccess } from './student-result-access.js';
import { StudentResultService } from './student-result.service.js';

const principal = (roleCode: number) =>
  ({ personId: 'person-1', roleCode, societyId: 'society-1' }) as Principal;
const tenant = { institutionIds: ['inst-1'] } as TenantContext;
const context: InstitutionContext = { institutionId: 'inst-1', societyId: 'society-1', tenant };
const exam = { id: 'exam-2', name: 'Term 2', exam_type: 2, start_date: '2026-11-10' } as ExamRow;
const published = {
  publication_id: 'publication-1',
  section_id: 'section-1',
  published_at: new Date('2026-09-01T10:00:00Z'),
  exam_id: 'exam-1',
  exam_name: 'Term 1',
  exam_type: 2,
  start_date: '2026-08-10',
  total_obtained: '70.00',
  total_max: 100,
  percentage: '70.00',
  grade_name: 'B2',
  is_passed: true,
  subject_results: [],
} satisfies PublishedCardRow;
const yearChoices = [
  { id: 'year-1', name: '2026-27', isCurrent: true },
  { id: 'year-0', name: '2025-26', isCurrent: false },
];
const result: SectionResult = {
  papers: [
    {
      id: 'paper-1',
      subjectId: 'subject-1',
      subjectName: 'Mathematics',
      examDate: '2026-11-10',
      maxMarks: 100,
      passingMarks: 35,
      sheetStatus: 3,
      lockedBy: 'person-9',
    },
  ],
  students: [
    {
      studentEnrolmentId: 'enrolment-1',
      studentId: 'student-1',
      rollNumber: '1',
      firstName: 'Asha',
      lastName: null,
      photoFileId: null,
      marks: [{ examPaperId: 'paper-1', isAbsent: false, obtainedMarks: 60 }],
      totalObtained: 60,
      totalMax: 100,
      percentage: 60,
      gradeName: 'C',
      isPassed: true,
    },
  ],
  bandCount: 1,
};

function build(
  options: {
    enrolment?: string;
    published?: PublishedCardRow[];
    marked?: { examId: string; sectionId: string }[];
    result?: SectionResult;
  } = {},
) {
  const tx = {} as Tx;
  const contextOf = vi.fn<StudentResultAccess['contextOf']>().mockResolvedValue(context);
  const enrolmentIn = vi
    .fn<StudentResultAccess['enrolmentIn']>()
    .mockResolvedValue('enrolment' in options ? options.enrolment : 'enrolment-1');
  const yearToRead = vi.fn<AcademicYearDirectory['yearToRead']>().mockResolvedValue('year-1');
  const choices = vi.fn<AcademicYearDirectory['choices']>().mockResolvedValue(yearChoices);
  const publishedOf = vi
    .fn<ResultPublicationRepository['publishedOf']>()
    .mockResolvedValue(options.published ?? []);
  const markedSections = vi
    .fn<MarksSheetRepository['markedSections']>()
    .mockResolvedValue(options.marked ?? []);
  const find = vi.fn<ExamRepository['find']>().mockResolvedValue(exam);
  const of = vi.fn<SectionResults['of']>().mockResolvedValue(options.result ?? result);
  const describe = vi
    .fn<PersonDirectory['describe']>()
    .mockResolvedValue(new Map([['person-9', { displayName: 'Ms Rao' }]]) as never);
  const service = new StudentResultService(
    { contextOf, enrolmentIn } as unknown as StudentResultAccess,
    {
      transaction: (_tenant: TenantContext, work: (tx: Tx) => unknown) => work(tx),
    } as unknown as DatabaseService,
    { publishedOf } as unknown as ResultPublicationRepository,
    { markedSections } as unknown as MarksSheetRepository,
    { find } as unknown as ExamRepository,
    { of } as unknown as SectionResults,
    { yearToRead, choices } as unknown as AcademicYearDirectory,
    { describe } as unknown as PersonDirectory,
  );
  return {
    service,
    contextOf,
    enrolmentIn,
    yearToRead,
    choices,
    publishedOf,
    markedSections,
    of,
    describe,
  };
}

describe('StudentResultService.read', () => {
  it('shows a parent the published results of their child, and reads no live marks', async () => {
    const t = build({
      published: [published],
      marked: [{ examId: 'exam-2', sectionId: 'section-1' }],
    });
    const shown = await t.service.read(principal(5), 'student-1', {});
    expect(t.contextOf).toHaveBeenCalledWith(expect.objectContaining({ roleCode: 5 }), 'student-1');
    expect(t.yearToRead).toHaveBeenCalledWith(expect.anything(), 'inst-1', undefined);
    expect(shown.studentId).toBe('student-1');
    expect(shown.academicYearId).toBe('year-1');
    expect(shown.results.map((card) => card.exam.name)).toEqual(['Term 1']);
    expect(shown.years).toEqual(yearChoices);
    expect(t.choices).toHaveBeenCalledWith(expect.anything(), 'inst-1');
    expect(t.markedSections).not.toHaveBeenCalled();
    expect(t.of).not.toHaveBeenCalled();
  });

  it('adds to staff the live results of exams not published for the section, naming who verified', async () => {
    const t = build({
      published: [published],
      marked: [
        { examId: 'exam-1', sectionId: 'section-1' },
        { examId: 'exam-2', sectionId: 'section-1' },
      ],
    });
    const shown = await t.service.read(principal(3), 'student-1', { academicYearId: 'year-1' });
    expect(t.of).toHaveBeenCalledTimes(1);
    expect(t.of).toHaveBeenCalledWith(expect.anything(), 'exam-2', 'section-1', 'inst-1');
    expect(shown.results.map((card) => [card.exam.name, card.publishedAt === null])).toEqual([
      ['Term 1', false],
      ['Term 2', true],
    ]);
    expect(shown.results[1]!.subjects[0]!.verifiedBy).toBe('Ms Rao');
  });

  it('leaves out a live result whose student has no mark yet', async () => {
    const t = build({
      marked: [{ examId: 'exam-2', sectionId: 'section-1' }],
      result: {
        ...result,
        students: [{ ...result.students[0]!, percentage: null, isPassed: null }],
      },
    });
    expect((await t.service.read(principal(3), 'student-1', {})).results).toEqual([]);
  });

  it('has no result for a student who was not enrolled in the year', async () => {
    const t = build({ enrolment: undefined });
    const shown = await t.service.read(principal(3), 'student-1', {});
    expect(shown.results).toEqual([]);
    expect(shown.years).toEqual(yearChoices);
    expect(t.publishedOf).not.toHaveBeenCalled();
  });

  it('passes on what People refuses, reading nothing', async () => {
    const t = build();
    t.contextOf.mockRejectedValue(AppException.notFound());
    await expect(t.service.read(principal(5), 'student-1', {})).rejects.toBeInstanceOf(
      AppException,
    );
    expect(t.yearToRead).not.toHaveBeenCalled();
  });
});
