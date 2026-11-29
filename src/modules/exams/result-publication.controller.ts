import { Body, Controller, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { PublishResultDto, WithdrawResultDto } from './result-publication.dto.js';
import type { ResultPublicationResource } from './result-publication.resource.js';
import { ResultPublicationService } from './result-publication.service.js';

const ADMINS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];

/** EXM-21 and EXM-22 (API design 10.16): publishing a section's result and withdrawing it (PRD 7.11 step 7). */
@ApiTags('Exams')
@Controller()
export class ResultPublicationController {
  constructor(private readonly publications: ResultPublicationService) {}

  @Policy({
    roles: ADMINS,
    scope: 'institution',
    operationId: 'EXM-21',
    rule: 'Publishes a section’s result of an exam: every paper’s marks Locked (422 SHEETS_NOT_LOCKED with the papers still open, NO_PAPERS), the Institution has a grade band (422 NO_GRADE_BANDS), 409 ALREADY_PUBLISHED while a live publication of the section exists; freezes each student’s totals, grade, pass and per-subject marks with “Verified By”, audited, and tells the section’s guardians in the same transaction; an Owner or an Admin of the Institution; 404 for an exam or section out of reach',
  })
  @Post('exams/:examId/publications')
  async publish(
    @CurrentPrincipal() principal: Principal,
    @Param('examId', UuidParamPipe) examId: string,
    @Body() body: PublishResultDto,
  ): Promise<ApiResult<ResultPublicationResource>> {
    return ApiResult.created(await this.publications.publish(principal, examId, body));
  }

  @Policy({
    roles: ADMINS,
    scope: 'institution',
    operationId: 'EXM-22',
    rule: 'Withdraws a Published result with a reason (1 to 500 characters): parents no longer read it, and publishing the section again adds a new publication; 409 INVALID_STATE for one already withdrawn; audited with the reason; 404 for a publication out of reach',
  })
  @Post('result-publications/:publicationId/withdraw')
  withdraw(
    @CurrentPrincipal() principal: Principal,
    @Param('publicationId', UuidParamPipe) publicationId: string,
    @Body() body: WithdrawResultDto,
  ): Promise<ResultPublicationResource> {
    return this.publications.withdraw(principal, publicationId, body);
  }
}
