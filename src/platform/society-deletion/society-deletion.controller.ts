import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { superAdminPolicy } from '../../common/auth/platform-policy.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { ScheduleDeletionDto } from './society-deletion.dto.js';
import type { DeletionPreview, DeletionStatusResource } from './society-deletion.resource.js';
import { SocietyDeletionService } from './society-deletion.service.js';

@ApiTags('Platform: Societies')
@Controller('platform/societies/:societyId')
export class SocietyDeletionController {
  constructor(private readonly deletions: SocietyDeletionService) {}

  @superAdminPolicy(
    'PLT-61',
    'What deleting a deactivated Society would remove, its exports and whose logins would stay',
  )
  @Get('deletion-preview')
  preview(
    @CurrentPrincipal() principal: Principal,
    @Param('societyId', UuidParamPipe) societyId: string,
  ): Promise<DeletionPreview> {
    return this.deletions.preview(principal, societyId);
  }

  @superAdminPolicy(
    'PLT-62',
    'Schedules the deletion of a deactivated Society’s data 30 days out: its name and an authenticator code',
  )
  @Post('deletion')
  @HttpCode(HttpStatus.OK)
  schedule(
    @CurrentPrincipal() principal: Principal,
    @Param('societyId', UuidParamPipe) societyId: string,
    @Body() body: ScheduleDeletionDto,
  ): Promise<{ id: string; deletionStatus: 1; deletionDueAt: string }> {
    return this.deletions.schedule(principal, societyId, body);
  }

  @superAdminPolicy('PLT-63', 'Cancels a scheduled deletion that has not started')
  @Delete('deletion')
  cancel(
    @CurrentPrincipal() principal: Principal,
    @Param('societyId', UuidParamPipe) societyId: string,
  ): Promise<{ id: string; deletionStatus: 0 }> {
    return this.deletions.cancel(principal, societyId);
  }

  @superAdminPolicy('PLT-64', 'Where a Society’s deletion stands, with its progress')
  @Get('deletion')
  status(
    @CurrentPrincipal() principal: Principal,
    @Param('societyId', UuidParamPipe) societyId: string,
  ): Promise<DeletionStatusResource> {
    return this.deletions.status(principal, societyId);
  }
}
