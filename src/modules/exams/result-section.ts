import { Injectable } from '@nestjs/common';
import type { Tx } from '../../platform/database/index.js';
import { SubjectDirectory } from '../academic-setup/index.js';
import { ExamPaperRepository, type ExamPaperRow } from './exam-paper.repository.js';
import { ExamPeople, type ExamStudent } from './exam-people.js';
import { GradeBandRepository } from './grade-band.repository.js';
import { decimalOf } from './grade-band.rules.js';
import { MarksSheetRepository } from './marks-sheet.repository.js';
import {
  byRoll,
  totalsOf,
  type GradeRange,
  type ResultMark,
  type ResultPaper,
  type StudentTotals,
} from './result.rules.js';

/** A paper of the section with its subject's name, its day and where its marks stand. */
export interface SectionPaper extends ResultPaper {
  subjectName: string;
  examDate: string;
}

/** A student of the section's roll, with the marks on each paper they have one and what they come to. */
export interface SectionStudent extends ExamStudent, StudentTotals {
  marks: ResultMark[];
}

/** One section's results as they stand: its papers, its students and the grade bands the Institution has. */
export interface SectionResult {
  papers: SectionPaper[];
  students: SectionStudent[];
  bandCount: number;
}

/**
 * Reads what a section's result is made of (API design 10.16): the active papers of the exam for the section with their
 * live sheets, the students placed in the section on any of the papers' days, and each student's marks and totals. One
 * place for the live view (EXM-19), the preview (EXM-20) and the publication itself, so all three agree.
 */
@Injectable()
export class SectionResults {
  constructor(
    private readonly papers: ExamPaperRepository,
    private readonly sheets: MarksSheetRepository,
    private readonly bands: GradeBandRepository,
    private readonly subjects: SubjectDirectory,
    private readonly examPeople: ExamPeople,
  ) {}

  async of(
    tx: Tx,
    examId: string,
    sectionId: string,
    institutionId: string,
  ): Promise<SectionResult> {
    const rows = await this.papers.ofExam(tx, examId, sectionId);
    const names = await this.subjects.names(tx, [...new Set(rows.map((row) => row.subject_id))]);
    const marksOf = await this.marksOf(tx, rows);
    const bands = await this.bands.active(tx, institutionId);
    const ranges: GradeRange[] = bands.map((band) => ({
      name: band.name,
      minPercentage: decimalOf(band.min_percentage),
      maxPercentage: decimalOf(band.max_percentage),
    }));
    const papers: SectionPaper[] = rows.map((row) => ({
      id: row.id,
      subjectId: row.subject_id,
      subjectName: names.get(row.subject_id) ?? '',
      examDate: row.exam_date,
      maxMarks: row.max_marks,
      passingMarks: row.passing_marks,
      sheetStatus: marksOf.get(row.id)?.status ?? null,
    }));
    const roll = await this.rollOf(tx, sectionId, rows);
    return {
      papers,
      students: roll.map((student) => {
        const marks = [...marksOf.values()].flatMap(
          (paper) => paper.byEnrolment.get(student.studentEnrolmentId) ?? [],
        );
        return { ...student, marks, ...totalsOf(papers, marks, ranges) };
      }),
      bandCount: bands.length,
    };
  }

  /** The live sheet of each paper, with its lines by student; a paper with no live sheet has no entry. */
  private async marksOf(
    tx: Tx,
    papers: readonly ExamPaperRow[],
  ): Promise<Map<string, { status: number; byEnrolment: Map<string, ResultMark> }>> {
    const found = new Map<string, { status: number; byEnrolment: Map<string, ResultMark> }>();
    for (const paper of papers) {
      const sheet = await this.sheets.findLive(tx, paper.id);
      if (!sheet) continue;
      const lines = await this.sheets.linesOf(tx, sheet.id);
      found.set(paper.id, {
        status: sheet.sheet_status,
        byEnrolment: new Map(
          lines.map((line) => [
            line.student_enrolment_id,
            {
              examPaperId: paper.id,
              isAbsent: line.is_absent,
              obtainedMarks: decimalOf(line.obtained_marks),
            },
          ]),
        ),
      });
    }
    return found;
  }

  /** The students placed in the section on any day a paper is sat, each once, by roll number. */
  private async rollOf(
    tx: Tx,
    sectionId: string,
    papers: readonly ExamPaperRow[],
  ): Promise<ExamStudent[]> {
    const roll = new Map<string, ExamStudent>();
    for (const date of new Set(papers.map((paper) => paper.exam_date))) {
      for (const student of await this.examPeople.placedOn(tx, sectionId, date)) {
        if (!roll.has(student.studentEnrolmentId)) roll.set(student.studentEnrolmentId, student);
      }
    }
    return [...roll.values()].toSorted(byRoll);
  }
}
