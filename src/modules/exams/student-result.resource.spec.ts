import type { PublishedCardRow } from './result-publication.repository.js';
import type { SectionPaper, SectionStudent } from './result-section.js';
import { liveCard, orderedCards, publishedCard } from './student-result.resource.js';

const row: PublishedCardRow = {
  publication_id: 'publication-1',
  section_id: 'section-1',
  published_at: new Date('2026-09-01T10:00:00Z'),
  exam_id: 'exam-1',
  exam_name: 'Term 1',
  exam_type: 2,
  start_date: '2026-08-10',
  total_obtained: '135.50',
  total_max: 150,
  percentage: '90.33',
  grade_name: 'A1',
  is_passed: true,
  subject_results: [
    {
      subject: 'Mathematics',
      max: 100,
      pass: 35,
      obtained: 90.5,
      absent: false,
      verified_by: 'Ms Rao',
    },
    { subject: 'Science', max: 50, pass: 18, obtained: null, absent: true, verified_by: '' },
  ],
};

const paper: SectionPaper = {
  id: 'paper-1',
  subjectId: 'subject-1',
  subjectName: 'Mathematics',
  examDate: '2026-08-10',
  maxMarks: 100,
  passingMarks: 35,
  sheetStatus: 3,
  lockedBy: 'person-9',
};
const student: SectionStudent = {
  studentEnrolmentId: 'enrolment-1',
  studentId: 'student-1',
  rollNumber: '1',
  firstName: 'Asha',
  lastName: null,
  photoFileId: null,
  marks: [{ examPaperId: 'paper-1', isAbsent: false, obtainedMarks: 70 }],
  totalObtained: 70,
  totalMax: 100,
  percentage: 70,
  gradeName: 'B2',
  isPassed: true,
};

describe('publishedCard', () => {
  it('shows a published result as it was frozen, numbers as numbers and no verifier as null', () => {
    const { card, startDate, name } = publishedCard(row);
    expect(startDate).toBe('2026-08-10');
    expect(name).toBe('Term 1');
    expect(card).toEqual({
      exam: { id: 'exam-1', name: 'Term 1', examType: 2 },
      publishedAt: '2026-09-01T10:00:00.000Z',
      totalObtained: 135.5,
      totalMax: 150,
      percentage: 90.33,
      gradeName: 'A1',
      isPassed: true,
      subjects: [
        {
          subject: 'Mathematics',
          maxMarks: 100,
          passingMarks: 35,
          obtainedMarks: 90.5,
          isAbsent: false,
          verifiedBy: 'Ms Rao',
        },
        {
          subject: 'Science',
          maxMarks: 50,
          passingMarks: 18,
          obtainedMarks: null,
          isAbsent: true,
          verifiedBy: null,
        },
      ],
    });
  });
});

describe('liveCard', () => {
  const exam = { id: 'exam-1', name: 'Term 1', exam_type: 2, start_date: '2026-08-10' };

  it('shows the marks as they stand with no publication date, naming who verified a Locked paper', () => {
    const { card } = liveCard(exam, student, [paper], new Map([['person-9', 'Ms Rao']]));
    expect(card.publishedAt).toBeNull();
    expect(card).toMatchObject({
      totalObtained: 70,
      totalMax: 100,
      percentage: 70,
      gradeName: 'B2',
      isPassed: true,
    });
    expect(card.subjects).toEqual([
      {
        subject: 'Mathematics',
        maxMarks: 100,
        passingMarks: 35,
        obtainedMarks: 70,
        isAbsent: false,
        verifiedBy: 'Ms Rao',
      },
    ]);
  });

  it('has no verifier for a paper that is not Locked', () => {
    const open = { ...paper, sheetStatus: 2, lockedBy: null };
    expect(liveCard(exam, student, [open], new Map()).card.subjects[0]!.verifiedBy).toBeNull();
  });
});

const dated = (startDate: string, name: string) => ({
  startDate,
  name,
  card: { exam: { id: name, name, examType: 1 } } as never,
});

describe('orderedCards', () => {
  it('orders by the day the exam starts, then by name', () => {
    const ordered = orderedCards([
      dated('2026-09-01', 'B'),
      dated('2026-08-01', 'Z'),
      dated('2026-09-01', 'A'),
    ]);
    expect(ordered.map((card) => card.exam.name)).toEqual(['Z', 'A', 'B']);
  });
});
