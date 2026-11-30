import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { DatabaseService, type Tx } from '../../platform/database/index.js';
import { PersonDirectory } from '../../platform/identity/index.js';
import { AcademicYearDirectory } from '../academic-setup/index.js';
import { ExamRepository, type ExamRow } from './exam.repository.js';
import { MarksSheetRepository } from './marks-sheet.repository.js';
import {
  ResultPublicationRepository,
  type PublishedCardRow,
} from './result-publication.repository.js';
import { SectionResults, type SectionPaper, type SectionStudent } from './result-section.js';
import type { StudentResultsQueryDto } from './student-result.dto.js';
import {
  liveCard,
  orderedCards,
  publishedCard,
  type DatedCard,
  type StudentResultsResource,
} from './student-result.resource.js';
import { StudentResultAccess } from './student-result-access.js';

/** A result that is only live: the exam, the student's totals in a section and the papers they come from. */
interface LiveResult {
  exam: ExamRow;
  student: SectionStudent;
  papers: SectionPaper[];
}

/**
 * EXM-23 (API design 10.16): a student's results in an academic year, one card per exam, and the years to choose
 * among. A parent reads the published results of their own child only, as they were frozen, and a withdrawn
 * publication is no longer there. An Owner or an Admin of the Institution, and a teacher for a student of their own
 * sections, also read the results that are only live (marks entered, not yet published). Who may read a student is
 * People's to say (`StudentResultAccess`).
 */
@Injectable()
export class StudentResultService {
  constructor(
    private readonly access: StudentResultAccess,
    private readonly database: DatabaseService,
    private readonly publications: ResultPublicationRepository,
    private readonly sheets: MarksSheetRepository,
    private readonly exams: ExamRepository,
    private readonly results: SectionResults,
    private readonly years: AcademicYearDirectory,
    private readonly people: PersonDirectory,
  ) {}

  /**
   * 404 for a student out of reach (and any other child, for a parent), 403 `NOT_ASSIGNED` for a student a teacher
   * neither leads nor teaches, 403 `CHILD_ACCESS_BLOCKED` for a blocked child; 404 for an academic year that is not the
   * school's, 422 `CURRENT_YEAR_REQUIRED` when none is named and the school has no current year. A student not enrolled
   * in the year has no result.
   */
  async read(
    principal: Principal,
    studentId: string,
    query: StudentResultsQueryDto,
  ): Promise<StudentResultsResource> {
    const context = await this.access.contextOf(principal, studentId);
    const parent = principal.roleCode === RoleCode.StudentParent;
    const found = await this.database.transaction(context.tenant, async (tx) => {
      const yearId = await this.years.yearToRead(tx, context.institutionId, query.academicYearId);
      const choices = await this.years.choices(tx, context.institutionId);
      const enrolmentId = await this.access.enrolmentIn(tx, studentId, yearId);
      if (enrolmentId === undefined) return { yearId, choices, published: [], live: [] };
      const published = await this.publications.publishedOf(tx, enrolmentId, yearId);
      return {
        yearId,
        choices,
        published,
        live: parent
          ? []
          : await this.liveOf(tx, context.institutionId, enrolmentId, yearId, published),
      };
    });
    const people = await this.people.describe(
      found.live.flatMap(({ papers }) =>
        papers.flatMap((paper) => (paper.lockedBy === null ? [] : [paper.lockedBy])),
      ),
    );
    const verifiers = new Map([...people].map(([id, person]) => [id, person.displayName]));
    const cards: DatedCard[] = [
      ...found.published.map(publishedCard),
      ...found.live.map(({ exam, student, papers }) => liveCard(exam, student, papers, verifiers)),
    ];
    return {
      studentId,
      academicYearId: found.yearId,
      years: found.choices,
      results: orderedCards(cards),
    };
  }

  /** The student's results that are not published: marks in a section of an exam with no live publication. */
  private async liveOf(
    tx: Tx,
    institutionId: string,
    enrolmentId: string,
    yearId: string,
    published: readonly PublishedCardRow[],
  ): Promise<LiveResult[]> {
    const done = new Set(published.map((row) => `${row.exam_id}:${row.section_id}`));
    const live: LiveResult[] = [];
    for (const { examId, sectionId } of await this.sheets.markedSections(tx, enrolmentId, yearId)) {
      if (done.has(`${examId}:${sectionId}`)) continue;
      const exam = await this.exams.find(tx, examId);
      const result = await this.results.of(tx, examId, sectionId, institutionId);
      const student = result.students.find((s) => s.studentEnrolmentId === enrolmentId);
      if (exam && student?.percentage != null) live.push({ exam, student, papers: result.papers });
    }
    return live;
  }
}
