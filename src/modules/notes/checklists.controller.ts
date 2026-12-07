import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import {
  AddChecklistItemDto,
  CreateChecklistDto,
  RenameChecklistDto,
  UpdateChecklistItemDto,
} from './checklist.dto.js';
import { ChecklistService } from './checklist.service.js';
import { EVERYONE } from './notes.controller.js';
import type { ChecklistResource } from './notes.resource.js';

/** CHK-01 to CHK-09 (API design 9.10): the caller's own checklists, private to their author. */
@ApiTags('Checklists')
@Controller('checklists')
export class ChecklistsController {
  constructor(private readonly checklists: ChecklistService) {}

  @Policy({
    roles: EVERYONE,
    scope: 'self',
    operationId: 'CHK-01',
    rule: 'The caller’s own checklists with their progress and status; nobody else’s',
  })
  @Get()
  list(@CurrentPrincipal() principal: Principal): Promise<ApiResult<ChecklistResource[]>> {
    return this.checklists.list(principal);
  }

  @Policy({
    roles: EVERYONE,
    scope: 'self',
    operationId: 'CHK-02',
    rule: 'Writes a checklist of the caller’s own with its items',
  })
  @Post()
  create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateChecklistDto,
  ): Promise<ApiResult<ChecklistResource>> {
    return this.checklists.create(principal, body);
  }

  @Policy({
    roles: EVERYONE,
    scope: 'self',
    operationId: 'CHK-03',
    rule: 'One checklist of the caller’s own with its items; one that is not theirs is 404',
  })
  @Get(':checklistId')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('checklistId', UuidParamPipe) checklistId: string,
  ): Promise<ChecklistResource> {
    return this.checklists.get(principal, checklistId);
  }

  @Policy({
    roles: EVERYONE,
    scope: 'self',
    operationId: 'CHK-04',
    rule: 'Renames a checklist of the caller’s own; one that is not theirs is 404',
  })
  @Patch(':checklistId')
  rename(
    @CurrentPrincipal() principal: Principal,
    @Param('checklistId', UuidParamPipe) checklistId: string,
    @Body() body: RenameChecklistDto,
  ): Promise<ChecklistResource> {
    return this.checklists.rename(principal, checklistId, body);
  }

  @Policy({
    roles: EVERYONE,
    scope: 'self',
    operationId: 'CHK-05',
    rule: 'Deletes a checklist of the caller’s own and its items for good; one that is not theirs is 404',
  })
  @Delete(':checklistId')
  @HttpCode(200)
  delete(
    @CurrentPrincipal() principal: Principal,
    @Param('checklistId', UuidParamPipe) checklistId: string,
  ): Promise<{ id: string }> {
    return this.checklists.delete(principal, checklistId);
  }

  @Policy({
    roles: EVERYONE,
    scope: 'self',
    operationId: 'CHK-06',
    rule: 'Adds an item at the end of a checklist of the caller’s own; 400 TOO_MANY at 100 items',
  })
  @Post(':checklistId/items')
  addItem(
    @CurrentPrincipal() principal: Principal,
    @Param('checklistId', UuidParamPipe) checklistId: string,
    @Body() body: AddChecklistItemDto,
  ): Promise<ApiResult<ChecklistResource>> {
    return this.checklists.addItem(principal, checklistId, body);
  }

  @Policy({
    roles: EVERYONE,
    scope: 'self',
    operationId: 'CHK-07',
    rule: 'Ticks, unticks or rewords one item of a checklist of the caller’s own',
  })
  @Patch(':checklistId/items/:itemId')
  updateItem(
    @CurrentPrincipal() principal: Principal,
    @Param('checklistId', UuidParamPipe) checklistId: string,
    @Param('itemId', UuidParamPipe) itemId: string,
    @Body() body: UpdateChecklistItemDto,
  ): Promise<ChecklistResource> {
    return this.checklists.updateItem(principal, checklistId, itemId, body);
  }

  @Policy({
    roles: EVERYONE,
    scope: 'self',
    operationId: 'CHK-08',
    rule: 'Removes one item of a checklist of the caller’s own',
  })
  @Delete(':checklistId/items/:itemId')
  @HttpCode(200)
  removeItem(
    @CurrentPrincipal() principal: Principal,
    @Param('checklistId', UuidParamPipe) checklistId: string,
    @Param('itemId', UuidParamPipe) itemId: string,
  ): Promise<ChecklistResource> {
    return this.checklists.removeItem(principal, checklistId, itemId);
  }

  @Policy({
    roles: EVERYONE,
    scope: 'self',
    operationId: 'CHK-09',
    rule: 'Ticks every item of a checklist of the caller’s own ("Mark All Done")',
  })
  @Post(':checklistId/mark-all-done')
  @HttpCode(200)
  markAllDone(
    @CurrentPrincipal() principal: Principal,
    @Param('checklistId', UuidParamPipe) checklistId: string,
  ): Promise<ChecklistResource> {
    return this.checklists.markAllDone(principal, checklistId);
  }
}
