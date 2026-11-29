import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { DatabaseService, type Tx } from '../../platform/database/index.js';
import { TeachingStaff } from '../academic-setup/index.js';
import { ExamPaperService } from './exam-paper.service.js';
import type { ExamRow } from './exam.repository.js';
import type { SectionResultQueryDto } from './result.dto.js';
import {
  resultPreviewResource,
  sectionResultResource,
  type ResultPreviewResource,
  type SectionResultResource,
} from './result.resource.js';
import { blockersOf } from './result.rules.js';
import { ResultPublicationRepository } from './result-publication.repository.js';
import { SectionResults, type SectionResult } from './result-section.js';

/**
 * EXM-19 and EXM-20 (API design 10.16): a section's results as the marks stand now, and what publishing them would
 * publish. A Society Owner and an Institution Admin read any section of an Institution they reach, a teacher the sections
 * they lead or teach. Nothing is written.
 */
@Injectable()
export class ResultService {
  constructor(
    private readonly database: DatabaseService,
    private readonly publications: ResultPublicationRepository,
    private readonly results: SectionResults,
    private readonly teaching: TeachingStaff,
    private readonly paperService: ExamPaperService,
  ) {}

  /**
   * EXM-19: the students placed in the section on the days of its papers with the marks they have on each paper and
   * their total, percentage, grade and pass over those (Draft and Submitted marks count: this is the live view). 404 for
   * an exam or section out of reach; 403 `NOT_ASSIGNED` for a teacher who neither leads nor teaches the section.
   */
  async read(
    principal: Principal,
    examId: string,
    query: SectionResultQueryDto,
  ): Promise<SectionResultResource> {
    const { exam, result } = await this.load(principal, examId, query.sectionId);
    return sectionResultResource(exam, query.sectionId, result);
  }

  /**
   * EXM-20: how many students the result holds, how many passed and the class average, with the blockers that would
   * refuse EXM-21: no paper, a paper whose marks are not Locked, no grade band.
   */
  async preview(
    principal: Principal,
    examId: string,
    query: SectionResultQueryDto,
  ): Promise<ResultPreviewResource> {
    const { result, publication } = await this.load(principal, examId, query.sectionId, (tx) =>
      this.publications.findLive(tx, examId, query.sectionId),
    );
    return resultPreviewResource(
      examId,
      query.sectionId,
      result,
      blockersOf(result.papers, result.bandCount),
      publication && { id: publication.id, publishedAt: publication.published_at },
    );
  }

  /**
   * The exam and the section's results in one transaction, after what a teacher may read; `also` reads one more thing
   * in it.
   */
  private async load<T = undefined>(
    principal: Principal,
    examId: string,
    sectionId: string,
    also?: (tx: Tx) => Promise<T>,
  ): Promise<{ exam: ExamRow; result: SectionResult; publication: T }> {
    const context = await this.paperService.contextOfExam(principal, examId);
    return this.database.transaction(context.tenant, async (tx) => {
      const exam = await this.results.examOf(tx, examId, sectionId, context.institutionId);
      if (principal.roleCode === RoleCode.TeacherStaff) {
        const own = await this.teaching.ownSectionIds(
          tx,
          principal.personId,
          context.institutionId,
        );
        if (!own.has(sectionId)) throw AppException.forbidden(ErrorCode.NOT_ASSIGNED);
      }
      return {
        exam,
        result: await this.results.of(tx, examId, sectionId, context.institutionId),
        publication: (await also?.(tx)) as T,
      };
    });
  }
}
