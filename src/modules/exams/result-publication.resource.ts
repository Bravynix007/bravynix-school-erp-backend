import { decimalOf } from './grade-band.rules.js';
import type { ResultPublicationRow } from './result-publication.repository.js';

/** One publication of a section's result as the API shows it (API design 10.16, EXM-21 and EXM-22). */
export interface ResultPublicationResource {
  id: string;
  examId: string;
  sectionId: string;
  /** 1 Published, 0 Withdrawn. */
  publicationStatus: number;
  publishedAt: string;
  totalStudents: number;
  passedStudents: number;
  classAveragePercentage: number | null;
  withdrawnAt: string | null;
  withdrawReason: string | null;
}

export function resultPublicationResource(row: ResultPublicationRow): ResultPublicationResource {
  return {
    id: row.id,
    examId: row.exam_id,
    sectionId: row.section_id,
    publicationStatus: row.publication_status,
    publishedAt: row.published_at.toISOString(),
    totalStudents: row.total_students,
    passedStudents: row.passed_students,
    classAveragePercentage: decimalOf(row.class_average_percentage),
    withdrawnAt: row.withdrawn_at?.toISOString() ?? null,
    withdrawReason: row.withdraw_reason,
  };
}
