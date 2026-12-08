import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { CreateNoteDto, UpdateNoteDto } from './note.dto.js';
import { NoteService } from './note.service.js';
import type { NoteResource } from './notes.resource.js';

/** Everyone who signs in has notes of their own: a Super Admin too (PRD 7.10). */
export const EVERYONE = [
  RoleCode.SuperAdmin,
  RoleCode.SocietyOwner,
  RoleCode.InstitutionAdmin,
  RoleCode.TeacherStaff,
  RoleCode.StudentParent,
];

/** NOTE-01 to NOTE-04 (API design 9.10): the caller's own notes, private to their author. */
@ApiTags('Notes')
@Controller('notes')
export class NotesController {
  constructor(private readonly notes: NoteService) {}

  @Policy({
    roles: EVERYONE,
    scope: 'self',
    operationId: 'NOTE-01',
    rule: 'The caller’s own notes, pinned first, then the one changed last; nobody else’s',
  })
  @Get()
  list(@CurrentPrincipal() principal: Principal): Promise<ApiResult<NoteResource[]>> {
    return this.notes.list(principal);
  }

  @Policy({
    roles: EVERYONE,
    scope: 'self',
    operationId: 'NOTE-02',
    rule: 'Writes a note of the caller’s own',
  })
  @Post()
  create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateNoteDto,
  ): Promise<ApiResult<NoteResource>> {
    return this.notes.create(principal, body);
  }

  @Policy({
    roles: EVERYONE,
    scope: 'self',
    operationId: 'NOTE-03',
    rule: 'Edits or pins a note of the caller’s own; one that is not theirs is 404',
  })
  @Patch(':noteId')
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('noteId', UuidParamPipe) noteId: string,
    @Body() body: UpdateNoteDto,
  ): Promise<NoteResource> {
    return this.notes.update(principal, noteId, body);
  }

  @Policy({
    roles: EVERYONE,
    scope: 'self',
    operationId: 'NOTE-04',
    rule: 'Deletes a note of the caller’s own for good; one that is not theirs is 404',
  })
  @Delete(':noteId')
  @HttpCode(200)
  delete(
    @CurrentPrincipal() principal: Principal,
    @Param('noteId', UuidParamPipe) noteId: string,
  ): Promise<{ id: string }> {
    return this.notes.delete(principal, noteId);
  }
}
