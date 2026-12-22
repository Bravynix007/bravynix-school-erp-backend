import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/auth/policy.decorator.js';
import { ApiResult } from '../../common/http/api-result.js';
import type { SuperAdminResource } from './account.resource.js';
import { BootstrapSuperAdminDto } from './bootstrap.dto.js';
import { BootstrapGuard } from './bootstrap.guard.js';
import { BootstrapService } from './bootstrap.service.js';

/** PLT-49: the one call that makes the first Super Admin (API design 10.4d). Not in the published OpenAPI. */
@ApiTags('Platform: Accounts')
@Controller('platform')
export class BootstrapController {
  constructor(private readonly bootstrap: BootstrapService) {}

  @Public({
    operationId: 'PLT-49',
    rule: 'Open only while BOOTSTRAP_TOKEN is set (else 404) and no Super Admin exists (else 409); the token in X-Bootstrap-Token is the credential; per-IP limit',
  })
  @ApiExcludeEndpoint()
  @UseGuards(BootstrapGuard)
  @Post('super-admins/bootstrap')
  async create(@Body() body: BootstrapSuperAdminDto): Promise<ApiResult<SuperAdminResource>> {
    return ApiResult.created(await this.bootstrap.createFirstSuperAdmin(body));
  }
}
