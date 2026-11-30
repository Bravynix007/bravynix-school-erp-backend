import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { StudentResultsQueryDto } from './student-result.dto.js';
import type { StudentResultsResource } from './student-result.resource.js';
import { StudentResultService } from './student-result.service.js';

const READERS = [
  RoleCode.SocietyOwner,
  RoleCode.InstitutionAdmin,
  RoleCode.TeacherStaff,
  RoleCode.StudentParent,
];

/** EXM-23 (API design 10.16): a student's results in an academic year. */
@ApiTags('Exams')
@Controller('students/:studentId/results')
export class StudentResultController {
  constructor(private readonly results: StudentResultService) {}

  @Policy({
    roles: READERS,
    scope: 'institution',
    operationId: 'EXM-23',
    rule: 'A student’s results in an academic year (the current year when none is named), one card per exam by the day it starts, each subject’s marks out of its maximum with who verified it, the total, percentage, grade and pass; a parent reads their own child’s published results only, as frozen, and a withdrawn publication is gone (404 for another child, 403 CHILD_ACCESS_BLOCKED for a blocked one); an Owner or an Admin of the Institution, and a teacher for a student of their own sections this year (403 NOT_ASSIGNED), also read results that are only live (`publishedAt` null); 404 for a student or year out of reach',
  })
  @Get()
  read(
    @CurrentPrincipal() principal: Principal,
    @Param('studentId', UuidParamPipe) studentId: string,
    @Query() query: StudentResultsQueryDto,
  ): Promise<StudentResultsResource> {
    return this.results.read(principal, studentId, query);
  }
}
