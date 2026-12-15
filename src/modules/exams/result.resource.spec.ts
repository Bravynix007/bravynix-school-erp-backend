import type { SectionResult } from './result-section.js';
import { resultPreviewResource, sectionResultResource } from './result.resource.js';
import { blockersOf } from './result.rules.js';

const paper = {
  id: 'paper-1',
  subjectId: 'subject-1',
  subjectName: 'Mathematics',
  examDate: '2026-08-10',
  maxMarks: 100,
  passingMarks: 35,
  sheetStatus: 2,
  lockedBy: null,
};
const student = {
  studentEnrolmentId: 'enrolment-1',
  studentId: 'student-1',
  rollNumber: '1',
  firstName: 'Asha',
  lastName: null,
  photoFileId: 'file-1',
  marks: [{ examPaperId: 'paper-1', isAbsent: false, obtainedMarks: 80 }],
  totalObtained: 80,
  totalMax: 100,
  percentage: 80,
  gradeName: 'A',
  isPassed: true,
};
const failed = {
  ...student,
  studentEnrolmentId: 'enrolment-2',
  marks: [{ examPaperId: 'paper-1', isAbsent: true, obtainedMarks: null }],
  totalObtained: 0,
  percentage: 0,
  gradeName: null,
  isPassed: false,
};
const result: SectionResult = { papers: [paper], students: [student, failed], bandCount: 1 };

describe('sectionResultResource', () => {
  it('shows the exam, the papers and each student with their marks and totals', () => {
    expect(
      sectionResultResource({ id: 'exam-1', name: 'Term 1', exam_type: 2 }, 'section-1', result),
    ).toEqual({
      exam: { id: 'exam-1', name: 'Term 1', examType: 2 },
      sectionId: 'section-1',
      papers: [
        {
          id: 'paper-1',
          subject: { id: 'subject-1', name: 'Mathematics' },
          examDate: '2026-08-10',
          maxMarks: 100,
          passingMarks: 35,
          sheetStatus: 2,
        },
      ],
      students: [
        {
          studentEnrolmentId: 'enrolment-1',
          studentId: 'student-1',
          rollNumber: '1',
          firstName: 'Asha',
          lastName: null,
          photoFileId: 'file-1',
          totalObtained: 80,
          totalMax: 100,
          percentage: 80,
          gradeName: 'A',
          isPassed: true,
          marks: [{ examPaperId: 'paper-1', isAbsent: false, obtainedMarks: 80 }],
        },
        expect.objectContaining({ studentEnrolmentId: 'enrolment-2', isPassed: false }),
      ],
    });
  });

  it('never carries a remark', () => {
    const withRemark = {
      ...result,
      students: [{ ...student, marks: [{ ...student.marks[0]!, remarks: 'Good' }] }],
    };
    const shown = sectionResultResource(
      { id: 'exam-1', name: 'Term 1', exam_type: 2 },
      'section-1',
      withRemark,
    );
    expect(JSON.stringify(shown)).not.toContain('remarks');
  });
});

describe('resultPreviewResource', () => {
  it('counts the students, those who passed and the class average, and names the papers still open', () => {
    expect(
      resultPreviewResource('exam-1', 'section-1', result, blockersOf(result.papers, 0), undefined),
    ).toEqual({
      examId: 'exam-1',
      sectionId: 'section-1',
      totalStudents: 2,
      passedStudents: 1,
      classAveragePercentage: 40,
      publication: null,
      blockers: [
        {
          code: 'SHEETS_NOT_LOCKED',
          papers: [
            {
              examPaperId: 'paper-1',
              subject: { id: 'subject-1', name: 'Mathematics' },
              sheetStatus: 2,
            },
          ],
        },
        { code: 'NO_GRADE_BANDS' },
      ],
    });
  });

  it('has an empty average and no blocker for a section with no student and nothing in the way', () => {
    const locked = { ...result, papers: [{ ...paper, sheetStatus: 3 }], students: [] };
    expect(
      resultPreviewResource('exam-1', 'section-1', locked, blockersOf(locked.papers, 1), undefined),
    ).toEqual({
      examId: 'exam-1',
      sectionId: 'section-1',
      totalStudents: 0,
      passedStudents: 0,
      classAveragePercentage: null,
      publication: null,
      blockers: [],
    });
  });

  it('shows a live publication, first among the blockers', () => {
    const locked = { ...result, papers: [{ ...paper, sheetStatus: 3 }] };
    const shown = resultPreviewResource(
      'exam-1',
      'section-1',
      locked,
      blockersOf(locked.papers, 1),
      { id: 'publication-1', publishedAt: new Date('2026-09-01T05:00:00.000Z') },
    );
    expect(shown.publication).toEqual({
      id: 'publication-1',
      publishedAt: '2026-09-01T05:00:00.000Z',
    });
    expect(shown.blockers).toEqual([{ code: 'ALREADY_PUBLISHED' }]);
  });

  it('counts only the students with a mark, as publishing would', () => {
    const unmarked = {
      ...student,
      studentEnrolmentId: 'enrolment-3',
      marks: [],
      totalObtained: 0,
      totalMax: 0,
      percentage: null,
      isPassed: null,
    };
    const shown = resultPreviewResource(
      'exam-1',
      'section-1',
      { ...result, students: [student, unmarked] },
      [],
      undefined,
    );
    expect(shown).toMatchObject({
      totalStudents: 1,
      passedStudents: 1,
      classAveragePercentage: 80,
    });
  });
});
