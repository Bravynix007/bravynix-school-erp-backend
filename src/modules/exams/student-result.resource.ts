import type { YearChoice } from '../academic-setup/index.js';
import { decimalOf } from './grade-band.rules.js';
import type { PublishedCardRow } from './result-publication.repository.js';
import { frozenSubjects, type FrozenSubject } from './result-publication.rules.js';
import type { SectionPaper, SectionStudent } from './result-section.js';

/** One paper of a result card: the marks out of the maximum, and who verified them. */
export interface ResultSubjectResource {
  subject: string;
  maxMarks: number;
  passingMarks: number;
  /** `null` for a paper the student was Absent in. */
  obtainedMarks: number | null;
  isAbsent: boolean;
  /** The admin who locked the paper's sheet; `null` while it is not Locked. */
  verifiedBy: string | null;
}

/**
 * One exam's result of a student. `publishedAt` is `null` for a result that is only live (marks entered, not yet
 * published); a parent is only ever shown published ones. Remarks are never part of a result (DDD 9.7).
 */
export interface StudentResultCard {
  exam: { id: string; name: string; examType: number };
  publishedAt: string | null;
  totalObtained: number;
  totalMax: number;
  percentage: number;
  gradeName: string | null;
  isPassed: boolean;
  subjects: ResultSubjectResource[];
}

/**
 * EXM-23: a student's results in an academic year, one card per exam, by the day the exam starts, and the years of the
 * student's Institution to choose among (the latest start first), so a parent can go back through every year.
 */
export interface StudentResultsResource {
  studentId: string;
  academicYearId: string;
  years: YearChoice[];
  results: StudentResultCard[];
}

/** A card with the day its exam starts, which orders the cards and is not shown. */
export interface DatedCard {
  startDate: string;
  name: string;
  card: StudentResultCard;
}

const subjectResource = (subject: FrozenSubject): ResultSubjectResource => ({
  subject: subject.subject,
  maxMarks: subject.max,
  passingMarks: subject.pass,
  obtainedMarks: subject.obtained,
  isAbsent: subject.absent,
  verifiedBy: subject.verified_by === '' ? null : subject.verified_by,
});

/** A published result as it was frozen, whatever has changed since. */
export function publishedCard(row: PublishedCardRow): DatedCard {
  return {
    startDate: row.start_date,
    name: row.exam_name,
    card: {
      exam: { id: row.exam_id, name: row.exam_name, examType: row.exam_type },
      publishedAt: row.published_at.toISOString(),
      totalObtained: decimalOf(row.total_obtained),
      totalMax: row.total_max,
      percentage: decimalOf(row.percentage),
      gradeName: row.grade_name,
      isPassed: row.is_passed,
      subjects: (row.subject_results as FrozenSubject[]).map(subjectResource),
    },
  };
}

/** A result as the marks stand now, for a student of a section whose result is not published (staff only). */
export function liveCard(
  exam: { id: string; name: string; exam_type: number; start_date: string },
  student: SectionStudent,
  papers: readonly SectionPaper[],
  verifiers: ReadonlyMap<string, string>,
): DatedCard {
  return {
    startDate: exam.start_date,
    name: exam.name,
    card: {
      exam: { id: exam.id, name: exam.name, examType: exam.exam_type },
      publishedAt: null,
      totalObtained: student.totalObtained,
      totalMax: student.totalMax,
      percentage: student.percentage!,
      gradeName: student.gradeName,
      isPassed: student.isPassed!,
      subjects: frozenSubjects(student, papers, verifiers).map(subjectResource),
    },
  };
}

/** The cards by the day their exam starts, then by name. */
export function orderedCards(cards: readonly DatedCard[]): StudentResultCard[] {
  return cards
    .toSorted(
      (a, b) =>
        (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0) ||
        a.name.localeCompare(b.name),
    )
    .map(({ card }) => card);
}
