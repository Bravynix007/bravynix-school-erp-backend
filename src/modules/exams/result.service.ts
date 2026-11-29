import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { DatabaseService } from '../../platform/database/index.js';
import { SectionDirectory, TeachingStaff } from '../academic-setup/index.js';
import { ExamPaperService } from './exam-paper.service.js';
import { ExamRepository, type ExamRow } from './exam.repository.js';
import type { SectionResultQueryDto } from './result.dto.js';
import {
  resultPreviewResource,
  sectionResultResource,
  type ResultPreviewResource,
  type SectionResultResource,
} from './result.resource.js';
import { blockersOf } from './result.rules.js';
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
    private readonly exams: ExamRepository,
    private readonly results: SectionResults,
    private readonly sections: SectionDirectory,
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
    const { result } = await this.load(principal, examId, query.sectionId);
    return resultPreviewResource(
      examId,
      query.sectionId,
      result,
      blockersOf(result.papers, result.bandCount),
    );
  }

  private async load(
    principal: Principal,
    examId: string,
    sectionId: string,
  ): Promise<{ exam: ExamRow; result: SectionResult }> {
    const context = await this.paperService.contextOfExam(principal, examId);
    return this.database.transaction(context.tenant, async (tx) => {
      const exam = await this.exams.find(tx, examId);
      const place = await this.sections.placeOf(tx, sectionId);
      if (
        !exam ||
        exam.status === 0 ||
        exam.institution_id !== context.institutionId ||
        !place ||
        place.institutionId !== context.institutionId
      ) {
        throw AppException.notFound();
      }
      if (principal.roleCode === RoleCode.TeacherStaff) {
        const own = await this.teaching.ownSectionIds(
          tx,
          principal.personId,
          context.institutionId,
        );
        if (!own.has(sectionId)) throw AppException.forbidden(ErrorCode.NOT_ASSIGNED);
      }
      return { exam, result: await this.results.of(tx, examId, sectionId, context.institutionId) };
    });
  }
}
