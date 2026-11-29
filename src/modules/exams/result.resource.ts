import type { SectionPaper, SectionResult } from './result-section.js';
import { classAverageOf, type Blocker } from './result.rules.js';

/** One paper of the section as a result lists it; `sheetStatus` is `null` while the paper has no live marks sheet. */
export interface ResultPaperResource {
  id: string;
  subject: { id: string; name: string };
  /** `YYYY-MM-DD`. */
  examDate: string;
  maxMarks: number;
  passingMarks: number;
  sheetStatus: number | null;
}

/** One student's mark on a paper; remarks are never part of a result (DDD 9.7). */
export interface ResultMarkResource {
  examPaperId: string;
  isAbsent: boolean;
  obtainedMarks: number | null;
}

/** One student of the section with what their marks come to; the fields after `marks` are empty until there is a mark. */
export interface ResultStudentResource {
  studentEnrolmentId: string;
  studentId: string;
  rollNumber: string;
  firstName: string;
  lastName: string | null;
  totalObtained: number;
  totalMax: number;
  percentage: number | null;
  gradeName: string | null;
  isPassed: boolean | null;
  marks: ResultMarkResource[];
}

/** EXM-19: a section's results as the marks stand now (API design 10.16). */
export interface SectionResultResource {
  exam: { id: string; name: string; examType: number };
  sectionId: string;
  papers: ResultPaperResource[];
  students: ResultStudentResource[];
}

/** A paper that keeps a result from being published, and where its marks stand. */
export interface BlockerResource {
  code: Blocker['code'];
  papers?: {
    examPaperId: string;
    subject: { id: string; name: string };
    sheetStatus: number | null;
  }[];
}

/** EXM-20: what publishing a section's result would publish, and what stands in the way. */
export interface ResultPreviewResource {
  examId: string;
  sectionId: string;
  totalStudents: number;
  passedStudents: number;
  classAveragePercentage: number | null;
  blockers: BlockerResource[];
}

const paperResource = (paper: SectionPaper): ResultPaperResource => ({
  id: paper.id,
  subject: { id: paper.subjectId, name: paper.subjectName },
  examDate: paper.examDate,
  maxMarks: paper.maxMarks,
  passingMarks: paper.passingMarks,
  sheetStatus: paper.sheetStatus,
});

export function sectionResultResource(
  exam: { id: string; name: string; exam_type: number },
  sectionId: string,
  result: SectionResult,
): SectionResultResource {
  return {
    exam: { id: exam.id, name: exam.name, examType: exam.exam_type },
    sectionId,
    papers: result.papers.map(paperResource),
    students: result.students.map((student) => ({
      studentEnrolmentId: student.studentEnrolmentId,
      studentId: student.studentId,
      rollNumber: student.rollNumber,
      firstName: student.firstName,
      lastName: student.lastName,
      totalObtained: student.totalObtained,
      totalMax: student.totalMax,
      percentage: student.percentage,
      gradeName: student.gradeName,
      isPassed: student.isPassed,
      marks: student.marks.map(({ examPaperId, isAbsent, obtainedMarks }) => ({
        examPaperId,
        isAbsent,
        obtainedMarks,
      })),
    })),
  };
}

export function resultPreviewResource(
  examId: string,
  sectionId: string,
  result: SectionResult,
  blockers: readonly Blocker<SectionPaper>[],
): ResultPreviewResource {
  return {
    examId,
    sectionId,
    totalStudents: result.students.length,
    passedStudents: result.students.filter((student) => student.isPassed === true).length,
    classAveragePercentage: classAverageOf(result.students.map((student) => student.percentage)),
    blockers: blockers.map((blocker) =>
      blocker.code === 'SHEETS_NOT_LOCKED'
        ? {
            code: blocker.code,
            papers: blocker.papers.map((paper) => ({
              examPaperId: paper.id,
              subject: { id: paper.subjectId, name: paper.subjectName },
              sheetStatus: paper.sheetStatus,
            })),
          }
        : { code: blocker.code },
    ),
  };
}
