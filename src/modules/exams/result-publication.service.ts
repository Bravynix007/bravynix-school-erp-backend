import { HttpStatus, Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService } from '../../platform/audit/index.js';
import { DatabaseService, isDuplicateOn, type Tx } from '../../platform/database/index.js';
import { PersonDirectory } from '../../platform/identity/index.js';
import { ScopeService } from '../../platform/tenancy/index.js';
import { ExamPaperService } from './exam-paper.service.js';
import type { ExamRow } from './exam.repository.js';
import type { PublishResultDto, WithdrawResultDto } from './result-publication.dto.js';
import { ResultPublicationNotifier } from './result-publication.notifier.js';
import {
  ResultPublicationRepository,
  type ResultPublicationRow,
} from './result-publication.repository.js';
import {
  resultPublicationResource,
  type ResultPublicationResource,
} from './result-publication.resource.js';
import { frozenSubjects, publicationAuditView } from './result-publication.rules.js';
import { SectionResults } from './result-section.js';
import { blockersOf, classAverageOf } from './result.rules.js';

/**
 * EXM-21 and EXM-22 (API design 10.16): publishing a section's result, which freezes each student's result for the
 * parents, and withdrawing it. A Society Owner and an Institution Admin of the Institution do both.
 */
@Injectable()
export class ResultPublicationService {
  constructor(
    private readonly database: DatabaseService,
    private readonly publications: ResultPublicationRepository,
    private readonly results: SectionResults,
    private readonly notifier: ResultPublicationNotifier,
    private readonly paperService: ExamPaperService,
    private readonly scope: ScopeService,
    private readonly people: PersonDirectory,
    private readonly clock: Clock,
    private readonly audit: AuditService,
  ) {}

  /**
   * EXM-21: freezes the result of every student with a mark in the section as it stands, once every paper's marks are
   * Locked, and tells the guardians. 404 for an exam or section out of reach; 409 `ALREADY_PUBLISHED` while a live
   * publication of the section exists; 422 `NO_PAPERS`, `SHEETS_NOT_LOCKED` (with the papers still open in
   * `data.papers`) and `NO_GRADE_BANDS`, in that order. The exam is held first, as a paper is added under it, so a
   * paper cannot appear while the result is being frozen. Audited `result_publication.published`.
   */
  async publish(
    principal: Principal,
    examId: string,
    body: PublishResultDto,
  ): Promise<ResultPublicationResource> {
    const context = await this.paperService.contextOfExam(principal, examId);
    const row = await this.database
      .transaction(context.tenant, async (tx) => {
        const exam = await this.results.examOf(
          tx,
          examId,
          body.sectionId,
          context.institutionId,
          true,
        );
        if (await this.publications.findLive(tx, examId, body.sectionId)) {
          throw AppException.conflict(ErrorCode.ALREADY_PUBLISHED);
        }
        return this.freeze(tx, principal, exam, body.sectionId);
      })
      .catch((error: unknown) => {
        // Two publications at once: the second finds the first's row once it commits (SDD 10.4).
        throw isDuplicateOn(error, 'uq_result_publications_live')
          ? AppException.conflict(ErrorCode.ALREADY_PUBLISHED)
          : error;
      });
    return resultPublicationResource(row);
  }

  /**
   * EXM-22: withdraws a Published result with a reason (1 to 500 characters). From then on parents no longer read it
   * (EXM-23 reads live publications only) and publishing the section again adds a new publication. 404 for a
   * publication out of reach; 409 `INVALID_STATE` for one already withdrawn. Audited `result_publication.withdrawn`
   * with the reason.
   */
  async withdraw(
    principal: Principal,
    publicationId: string,
    body: WithdrawResultDto,
  ): Promise<ResultPublicationResource> {
    const { tenant } = await this.scope.forPrincipal(principal);
    const found = await this.database.transaction(tenant, (tx) =>
      this.publications.find(tx, publicationId),
    );
    if (!found) throw AppException.notFound();
    const context = await this.scope.requireInstitution(principal, found.institution_id);
    const row = await this.database.transaction(context.tenant, async (tx) => {
      const current = await this.publications.find(tx, publicationId, true);
      if (!current) throw AppException.notFound();
      if (current.publication_status !== 1) throw AppException.conflict(ErrorCode.INVALID_STATE);
      const withdrawn = await this.publications.withdraw(tx, publicationId, {
        withdrawnAt: this.clock.now(),
        withdrawnBy: principal.personId,
        reason: body.reason,
      });
      await this.audit.record(tx, {
        action: 'result_publication.withdrawn',
        institutionId: withdrawn.institution_id,
        societyId: withdrawn.society_id,
        entityType: 'result_publication',
        entityId: withdrawn.id,
        before: publicationAuditView(current),
        after: publicationAuditView(withdrawn),
      });
      return withdrawn;
    });
    return resultPublicationResource(row);
  }

  private async freeze(
    tx: Tx,
    principal: Principal,
    exam: ExamRow,
    sectionId: string,
  ): Promise<ResultPublicationRow> {
    const result = await this.results.of(tx, exam.id, sectionId, exam.institution_id);
    const [blocker] = blockersOf(result.papers, result.bandCount);
    if (blocker?.code === 'SHEETS_NOT_LOCKED') {
      throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.SHEETS_NOT_LOCKED, {
        details: {
          papers: blocker.papers.map((paper) => ({
            examPaperId: paper.id,
            subject: paper.subjectName,
            sheetStatus: paper.sheetStatus,
          })),
        },
      });
    }
    if (blocker) throw AppException.businessRule(ErrorCode[blocker.code]);
    const students = result.students.filter((student) => student.percentage !== null);
    const people = await this.people.describe(
      result.papers.flatMap((paper) => (paper.lockedBy === null ? [] : [paper.lockedBy])),
    );
    const verifiers = new Map([...people].map(([id, person]) => [id, person.displayName]));
    const publication = await this.publications.insert(tx, {
      created_by: principal.personId,
      society_id: exam.society_id,
      institution_id: exam.institution_id,
      academic_year_id: exam.academic_year_id,
      exam_id: exam.id,
      section_id: sectionId,
      published_by: principal.personId,
      total_students: students.length,
      passed_students: students.filter((student) => student.isPassed).length,
      class_average_percentage: classAverageOf(students.map((student) => student.percentage)),
    });
    await this.publications.insertResults(
      tx,
      students.map((student) => ({
        result_publication_id: publication.id,
        student_enrolment_id: student.studentEnrolmentId,
        society_id: exam.society_id,
        institution_id: exam.institution_id,
        total_obtained: student.totalObtained,
        total_max: student.totalMax,
        percentage: student.percentage!,
        grade_name: student.gradeName,
        is_passed: student.isPassed!,
        subject_results: JSON.stringify(frozenSubjects(student, result.papers, verifiers)),
      })),
    );
    await this.audit.record(tx, {
      action: 'result_publication.published',
      institutionId: publication.institution_id,
      societyId: publication.society_id,
      entityType: 'result_publication',
      entityId: publication.id,
      after: publicationAuditView(publication),
    });
    await this.notifier.published(
      tx,
      exam,
      publication,
      new Set(students.map((student) => student.studentId)),
      result.papers
        .map((paper) => paper.examDate)
        .toSorted()
        .at(-1)!,
      principal.personId,
    );
    return publication;
  }
}
