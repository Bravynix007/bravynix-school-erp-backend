import type { Tx } from '../../platform/database/index.js';
import type { SectionDirectory, SubjectDirectory } from '../academic-setup/index.js';
import type { ExamPaperRepository, ExamPaperRow } from './exam-paper.repository.js';
import type { ExamPeople, ExamStudent } from './exam-people.js';
import type { ExamRepository, ExamRow } from './exam.repository.js';
import type { GradeBandRepository, GradeBandRow } from './grade-band.repository.js';
import type {
  MarksLineRow,
  MarksSheetRepository,
  MarksSheetRow,
} from './marks-sheet.repository.js';
import { SectionResults } from './result-section.js';

const tx = {} as Tx;
const paper = (id: string, subjectId: string, date: string, max: number, pass: number) =>
  ({
    id,
    subject_id: subjectId,
    exam_date: date,
    max_marks: max,
    passing_marks: pass,
  }) as ExamPaperRow;
const student = (id: string, roll: string): ExamStudent => ({
  studentEnrolmentId: id,
  studentId: `s-${id}`,
  rollNumber: roll,
  firstName: id,
  lastName: null,
  photoFileId: null,
});
const line = (enrolment: string, marks: string | null) =>
  ({
    student_enrolment_id: enrolment,
    obtained_marks: marks,
    is_absent: marks === null,
  }) as MarksLineRow;

function build(options: {
  sheets: Record<string, [number, MarksLineRow[]] | undefined>;
  bands?: number;
}) {
  const papers = [
    paper('maths', 'sub-1', '2026-08-10', 100, 35),
    paper('science', 'sub-2', '2026-08-11', 50, 20),
  ];
  const placed: Record<string, ExamStudent[]> = {
    '2026-08-10': [student('e1', '1'), student('e10', '10'), student('e2', '2')],
    '2026-08-11': [student('e1', '1'), student('e2', '2'), student('e3', '3')],
  };
  const placedOn = vi.fn<ExamPeople['placedOn']>((_tx, _section, date) =>
    Promise.resolve(placed[date] ?? []),
  );
  const findLive = vi.fn<MarksSheetRepository['findLive']>((_tx, paperId) => {
    const found = options.sheets[paperId];
    return Promise.resolve(
      found ? ({ id: `sheet-${paperId}`, sheet_status: found[0] } as MarksSheetRow) : undefined,
    );
  });
  const linesOf = vi.fn<MarksSheetRepository['linesOf']>((_tx, sheetId) =>
    Promise.resolve(options.sheets[sheetId.replace('sheet-', '')]![1]),
  );
  const results = new SectionResults(
    {} as unknown as ExamRepository,
    {} as unknown as SectionDirectory,
    {
      ofExam: vi.fn<ExamPaperRepository['ofExam']>().mockResolvedValue(papers),
    } as unknown as ExamPaperRepository,
    { findLive, linesOf } as unknown as MarksSheetRepository,
    {
      active: vi
        .fn<GradeBandRepository['active']>()
        .mockResolvedValue(
          options.bands === 0
            ? []
            : ([
                { name: 'A', min_percentage: '80.00', max_percentage: '100.00' },
              ] as GradeBandRow[]),
        ),
    } as unknown as GradeBandRepository,
    {
      names: vi.fn<SubjectDirectory['names']>().mockResolvedValue(
        new Map([
          ['sub-1', 'Mathematics'],
          ['sub-2', 'Science'],
        ]),
      ),
    } as unknown as SubjectDirectory,
    { placedOn } as unknown as ExamPeople,
  );
  return { results, placedOn };
}

describe('SectionResults.of', () => {
  it('lists the papers with where their marks stand, and the roll of every day a paper is sat, each student once by roll number', async () => {
    const t = build({
      sheets: {
        maths: [3, [line('e1', '90.50'), line('e10', '40'), line('e2', null)]],
        science: undefined,
      },
    });
    const found = await t.results.of(tx, 'exam-1', 'section-1', 'inst-1');
    expect(t.placedOn).toHaveBeenCalledTimes(2);
    expect(found.papers).toEqual([
      expect.objectContaining({ id: 'maths', subjectName: 'Mathematics', sheetStatus: 3 }),
      expect.objectContaining({ id: 'science', subjectName: 'Science', sheetStatus: null }),
    ]);
    expect(found.students.map((s) => s.rollNumber)).toEqual(['1', '2', '3', '10']);
    expect(found.bandCount).toBe(1);
  });

  it('works out each student from the marks they have, with the grade of the Institution', async () => {
    const t = build({
      sheets: {
        maths: [3, [line('e1', '90.50'), line('e10', '40'), line('e2', null)]],
        science: [2, [line('e1', '45'), line('e3', '10')]],
      },
    });
    const { students } = await t.results.of(tx, 'exam-1', 'section-1', 'inst-1');
    const by = (id: string) => students.find((s) => s.studentEnrolmentId === id)!;
    expect(by('e1')).toMatchObject({
      totalObtained: 135.5,
      totalMax: 150,
      percentage: 90.33,
      gradeName: 'A',
      isPassed: true,
    });
    expect(by('e1').marks).toHaveLength(2);
    expect(by('e2')).toMatchObject({ totalObtained: 0, totalMax: 100, isPassed: false });
    expect(by('e10')).toMatchObject({
      totalMax: 100,
      percentage: 40,
      gradeName: null,
      isPassed: true,
    });
    expect(by('e3')).toMatchObject({ totalMax: 50, percentage: 20, isPassed: false });
  });

  it('shows students with no mark yet, and no grade band when the Institution has none', async () => {
    const t = build({ sheets: { maths: undefined, science: undefined }, bands: 0 });
    const found = await t.results.of(tx, 'exam-1', 'section-1', 'inst-1');
    expect(found.bandCount).toBe(0);
    expect(found.students[0]).toMatchObject({
      totalMax: 0,
      percentage: null,
      gradeName: null,
      isPassed: null,
      marks: [],
    });
  });
});

const exam = { id: 'exam-1', status: 1, institution_id: 'inst-1' } as ExamRow;
const buildFor = (found: ExamRow | undefined, sectionInstitution: string | undefined) => {
  const find = vi.fn<ExamRepository['find']>().mockResolvedValue(found);
  const results = new SectionResults(
    { find } as unknown as ExamRepository,
    {
      placeOf: vi
        .fn<SectionDirectory['placeOf']>()
        .mockResolvedValue(
          sectionInstitution === undefined
            ? undefined
            : ({ institutionId: sectionInstitution } as Awaited<
                ReturnType<SectionDirectory['placeOf']>
              >),
        ),
    } as unknown as SectionDirectory,
    {} as unknown as ExamPaperRepository,
    {} as unknown as MarksSheetRepository,
    {} as unknown as GradeBandRepository,
    {} as unknown as SubjectDirectory,
    {} as unknown as ExamPeople,
  );
  return { results, find };
};

describe('SectionResults.examOf', () => {
  it('gives the exam, held when asked', async () => {
    const t = buildFor(exam, 'inst-1');
    expect(await t.results.examOf(tx, 'exam-1', 'section-1', 'inst-1')).toBe(exam);
    await t.results.examOf(tx, 'exam-1', 'section-1', 'inst-1', true);
    expect(t.find).toHaveBeenNthCalledWith(1, tx, 'exam-1', false);
    expect(t.find).toHaveBeenNthCalledWith(2, tx, 'exam-1', true);
  });

  it.each([
    ['an exam that is not there', undefined, 'inst-1'],
    ['a removed exam', { ...exam, status: 0 } as ExamRow, 'inst-1'],
    ['an exam of another Institution', { ...exam, institution_id: 'inst-2' } as ExamRow, 'inst-1'],
    ['a section that is not there', exam, undefined],
    ['a section of another Institution', exam, 'inst-2'],
  ])('is 404 for %s', async (_name, found, sectionInstitution) => {
    const t = buildFor(found, sectionInstitution);
    await expect(t.results.examOf(tx, 'exam-1', 'section-1', 'inst-1')).rejects.toMatchObject({
      status: 404,
    });
  });
});
