import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { SectionResultQueryDto } from './result.dto.js';
import type { ResultPreviewResource, SectionResultResource } from './result.resource.js';
import { ResultService } from './result.service.js';

const ADMINS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];

/** EXM-19 and EXM-20 (API design 10.16): a section's results as the marks stand, and what publishing them would publish. */
@ApiTags('Exams')
@Controller()
export class ResultController {
  constructor(private readonly results: ResultService) {}

  @Policy({
    roles: [...ADMINS, RoleCode.TeacherStaff],
    scope: 'institution',
    operationId: 'EXM-19',
    rule: 'A section’s students (those placed in it on the days of its papers, by roll number) with the marks on each paper and their total, percentage, grade and pass as the marks stand now, Draft and Submitted included; `sectionId` required; an Owner or an Admin of the Institution, or a teacher who leads or teaches the section at their home Institution (403 NOT_ASSIGNED); 404 for an exam or section out of reach',
  })
  @Get('exams/:examId/results')
  read(
    @CurrentPrincipal() principal: Principal,
    @Param('examId', UuidParamPipe) examId: string,
    @Query() query: SectionResultQueryDto,
  ): Promise<SectionResultResource> {
    return this.results.read(principal, examId, query);
  }

  @Policy({
    roles: ADMINS,
    scope: 'institution',
    operationId: 'EXM-20',
    rule: 'What publishing a section’s result would publish: students, how many passed, the class average, and the blockers (`NO_PAPERS`, `SHEETS_NOT_LOCKED` with the papers still open, `NO_GRADE_BANDS`); `sectionId` required; 404 for an exam or section out of reach',
  })
  @Get('exams/:examId/results/preview')
  preview(
    @CurrentPrincipal() principal: Principal,
    @Param('examId', UuidParamPipe) examId: string,
    @Query() query: SectionResultQueryDto,
  ): Promise<ResultPreviewResource> {
    return this.results.preview(principal, examId, query);
  }
}
