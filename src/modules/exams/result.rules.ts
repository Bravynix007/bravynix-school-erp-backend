import { SheetStatus } from './marks-sheet.rules.js';

/** A paper of the section's exam as a result counts it. `sheetStatus` is `null` while the paper has no live sheet. */
export interface ResultPaper {
  id: string;
  subjectId: string;
  maxMarks: number;
  passingMarks: number;
  sheetStatus: number | null;
}

/** One student's mark on one paper. `obtainedMarks` is `null` exactly when the student was Absent. */
export interface ResultMark {
  examPaperId: string;
  isAbsent: boolean;
  obtainedMarks: number | null;
}

/** A grade of the Institution: a range of percentages with both ends included. */
export interface GradeRange {
  name: string;
  minPercentage: number;
  maxPercentage: number;
}

/** What a student's marks come to (API design 10.16). Every field but the totals is empty while the student has no mark. */
export interface StudentTotals {
  totalObtained: number;
  totalMax: number;
  percentage: number | null;
  gradeName: string | null;
  isPassed: boolean | null;
}

/** What stops a section's result from being published (EXM-20). */
export type Blocker<P extends ResultPaper = ResultPaper> =
  | { code: 'NO_PAPERS' }
  | { code: 'SHEETS_NOT_LOCKED'; papers: readonly P[] }
  | { code: 'NO_GRADE_BANDS' };

/** A mark in hundredths, so that sums of two-decimal marks are exact. */
const hundredths = (marks: number): number => Math.round(marks * 100);

/**
 * `obtained` out of `max` as a percentage with two decimals, half up, worked in whole hundredths so that no floating
 * point sum can tip a half; `null` when nothing was set out of (`max` is 0).
 */
export function percentageOf(obtained: number, max: number): number | null {
  if (max === 0) return null;
  return Math.floor((hundredths(obtained) * 200 + max) / (2 * max)) / 100;
}

/** The grade whose range holds the percentage, or `null` when the bands leave it out (or there is none). */
export function gradeOf(percentage: number | null, bands: readonly GradeRange[]): string | null {
  if (percentage === null) return null;
  return (
    bands.find((band) => band.minPercentage <= percentage && percentage <= band.maxPercentage)
      ?.name ?? null
  );
}

/**
 * A student's totals over the papers they have a mark on, so that a paper the student was not on the roll of counts
 * for nothing. They pass when no such paper was missed (Absent) or marked under its passing marks (Proposed: API design
 * 10.16, PRD 7.11); with no mark yet, there is nothing to say.
 */
export function totalsOf(
  papers: readonly ResultPaper[],
  marks: readonly ResultMark[],
  bands: readonly GradeRange[],
): StudentTotals {
  const paperOf = new Map(papers.map((paper) => [paper.id, paper]));
  const counted = marks.flatMap((mark) => {
    const paper = paperOf.get(mark.examPaperId);
    return paper === undefined ? [] : [{ mark, paper }];
  });
  const obtained = counted.reduce((sum, { mark }) => sum + hundredths(mark.obtainedMarks ?? 0), 0);
  const totalMax = counted.reduce((sum, { paper }) => sum + paper.maxMarks, 0);
  const percentage = percentageOf(obtained / 100, totalMax);
  return {
    totalObtained: obtained / 100,
    totalMax,
    percentage,
    gradeName: gradeOf(percentage, bands),
    isPassed:
      counted.length === 0
        ? null
        : counted.every(
            ({ mark, paper }) => !mark.isAbsent && (mark.obtainedMarks ?? 0) >= paper.passingMarks,
          ),
  };
}

/** The mean of the percentages, with two decimals, half up; `null` when no student has one. */
export function classAverageOf(percentages: readonly (number | null)[]): number | null {
  const set = percentages.flatMap((percentage) =>
    percentage === null ? [] : [hundredths(percentage)],
  );
  if (set.length === 0) return null;
  const sum = set.reduce((total, value) => total + value, 0);
  return Math.floor((sum * 2 + set.length) / (2 * set.length)) / 100;
}

/**
 * What stops a result from being published: a section with no paper, a paper whose marks are not Locked (a sheet that is
 * missing, Draft or Submitted), and an Institution without a grade band (every report card carries a grade).
 */
export function blockersOf<P extends ResultPaper>(
  papers: readonly P[],
  bandCount: number,
): Blocker<P>[] {
  const open = papers.filter((paper) => paper.sheetStatus !== SheetStatus.Locked);
  return [
    ...(papers.length === 0 ? [{ code: 'NO_PAPERS' } as const] : []),
    ...(open.length > 0 ? [{ code: 'SHEETS_NOT_LOCKED', papers: open } as const] : []),
    ...(bandCount === 0 ? [{ code: 'NO_GRADE_BANDS' } as const] : []),
  ];
}

/** Roll numbers as a roll lists them: the shorter (numeric) ones first. */
export function byRoll(a: { rollNumber: string }, b: { rollNumber: string }): number {
  return (
    a.rollNumber.length - b.rollNumber.length ||
    (a.rollNumber < b.rollNumber ? -1 : a.rollNumber > b.rollNumber ? 1 : 0)
  );
}
