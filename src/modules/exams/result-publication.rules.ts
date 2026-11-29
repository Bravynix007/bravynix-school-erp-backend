import type { AuditValues } from '../../platform/audit/index.js';
import type { ResultPublicationRow } from './result-publication.repository.js';
import type { SectionPaper, SectionStudent } from './result-section.js';

/**
 * One paper of a frozen result, as `published_results.subject_results` keeps it (DDD 9.7): the names are the ones the
 * report card showed, so a later rename of a subject or a staff member never alters it.
 */
export interface FrozenSubject {
  subject: string;
  max: number;
  pass: number;
  obtained: number | null;
  absent: boolean;
  verified_by: string;
}

/** The papers of a student's result, in the order they were sat, each with who verified its marks. */
export function frozenSubjects(
  student: SectionStudent,
  papers: readonly SectionPaper[],
  verifiers: ReadonlyMap<string, string>,
): FrozenSubject[] {
  const paperOf = new Map(papers.map((paper) => [paper.id, paper]));
  return student.marks.flatMap((mark) => {
    const paper = paperOf.get(mark.examPaperId);
    return paper === undefined
      ? []
      : [
          {
            subject: paper.subjectName,
            max: paper.maxMarks,
            pass: paper.passingMarks,
            obtained: mark.obtainedMarks,
            absent: mark.isAbsent,
            verified_by: (paper.lockedBy !== null && verifiers.get(paper.lockedBy)) || '',
          },
        ];
  });
}

/** What the audit log keeps of a publication. */
export function publicationAuditView(row: ResultPublicationRow): AuditValues {
  return {
    exam_id: row.exam_id,
    section_id: row.section_id,
    publication_status: row.publication_status,
    total_students: row.total_students,
    passed_students: row.passed_students,
    class_average_percentage: row.class_average_percentage,
    withdraw_reason: row.withdraw_reason,
  };
}
