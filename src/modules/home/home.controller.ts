import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { HomeQueryDto } from './home.dto.js';
import type { HomeResource } from './home.resource.js';
import { HomeService } from './home.service.js';

@ApiTags('home')
@Controller('home')
export class HomeController {
  constructor(private readonly home: HomeService) {}

  @Policy({
    roles: [
      RoleCode.SocietyOwner,
      RoleCode.InstitutionAdmin,
      RoleCode.TeacherStaff,
      RoleCode.StudentParent,
    ],
    scope: 'institution',
    operationId: 'HOME-01',
    rule: 'Every card of the home screen for the active role in one answer: an Owner, an Admin or a teacher names `institutionId` (404 for one they do not reach), a parent names `studentId` (404 for any other child, 403 CHILD_ACCESS_BLOCKED for a blocked one); each card is computed on its own and one that fails is null and named in `meta.failedCards`',
  })
  @Get()
  read(
    @CurrentPrincipal() principal: Principal,
    @Query() query: HomeQueryDto,
  ): Promise<ApiResult<HomeResource>> {
    return this.home.read(principal, query);
  }
}
