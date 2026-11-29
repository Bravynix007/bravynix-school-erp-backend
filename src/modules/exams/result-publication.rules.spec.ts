import type { ResultPublicationRow } from './result-publication.repository.js';
import { frozenSubjects, publicationAuditView } from './result-publication.rules.js';
import type { SectionPaper, SectionStudent } from './result-section.js';

const paper = (
  id: string,
  subjectName: string,
  max: number,
  pass: number,
  lockedBy: string | null,
) =>
  ({
    id,
    subjectId: `s-${id}`,
    subjectName,
    examDate: '2026-08-10',
    maxMarks: max,
    passingMarks: pass,
    sheetStatus: 3,
    lockedBy,
  }) satisfies SectionPaper;
const papers = [
  paper('maths', 'Mathematics', 100, 35, 'user-1'),
  paper('science', 'Science', 50, 20, 'user-2'),
];
const student = {
  marks: [
    { examPaperId: 'science', isAbsent: false, obtainedMarks: 45 },
    { examPaperId: 'maths', isAbsent: true, obtainedMarks: null },
    { examPaperId: 'elsewhere', isAbsent: false, obtainedMarks: 9 },
  ],
} as SectionStudent;

describe('frozenSubjects', () => {
  it('freezes each paper the student has a mark on with the names the report card showed', () => {
    expect(
      frozenSubjects(
        student,
        papers,
        new Map([
          ['user-1', 'R. Nair'],
          ['user-2', 'S. Rao'],
        ]),
      ),
    ).toEqual([
      { subject: 'Science', max: 50, pass: 20, obtained: 45, absent: false, verified_by: 'S. Rao' },
      {
        subject: 'Mathematics',
        max: 100,
        pass: 35,
        obtained: null,
        absent: true,
        verified_by: 'R. Nair',
      },
    ]);
  });

  it('leaves the verifier empty when nobody is known to have locked the paper', () => {
    const frozen = frozenSubjects(
      student,
      [paper('maths', 'Mathematics', 100, 35, null), papers[1]!],
      new Map(),
    );
    expect(frozen.map((subject) => subject.verified_by)).toEqual(['', '']);
  });
});

describe('publicationAuditView', () => {
  it('keeps what a publication says, and why it was withdrawn', () => {
    expect(
      publicationAuditView({
        exam_id: 'exam-1',
        section_id: 'section-1',
        publication_status: 0,
        total_students: 30,
        passed_students: 28,
        class_average_percentage: '71.50',
        withdraw_reason: 'Wrong marks',
        published_at: new Date(),
      } as ResultPublicationRow),
    ).toEqual({
      exam_id: 'exam-1',
      section_id: 'section-1',
      publication_status: 0,
      total_students: 30,
      passed_students: 28,
      class_average_percentage: '71.50',
      withdraw_reason: 'Wrong marks',
    });
  });
});
