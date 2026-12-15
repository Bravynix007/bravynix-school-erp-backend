import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { ImportFromUrlDto, RequestUploadDto } from './files.dto.js';
import type { FileResource } from './files.resource.js';
import { FilesService, type UploadGrant } from './files.service.js';
import type { DownloadTicket } from './object-storage.js';

const ADMINS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];
/**
 * A teacher uploads only what a purpose allows them: their own photo (purpose 4); Super Admin only a Society's logo
 * (purpose 1), from the console.
 */
const UPLOADERS = [...ADMINS, RoleCode.TeacherStaff, RoleCode.SuperAdmin];

/** FIL-01 to FIL-03 (API design 15): ask for an upload, confirm it, get a link to the file. */
@ApiTags('Files')
@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Policy({
    roles: UPLOADERS,
    scope: 'institution',
    operationId: 'FIL-01',
    rule: 'Asks to upload a file for an Institution in scope, or for a Society its logo (Super Admin); the purpose decides the types and who may ask (API design 15.2): a teacher only their own photo',
  })
  @Post('uploads')
  async requestUpload(
    @CurrentPrincipal() principal: Principal,
    @Body() body: RequestUploadDto,
  ): Promise<ApiResult<UploadGrant>> {
    return ApiResult.created(await this.files.requestUpload(principal, body));
  }

  @Policy({
    roles: ADMINS,
    scope: 'institution',
    operationId: 'FIL-04',
    rule: 'Copies a banner picture from an https address into the public store for an Institution in scope, under the SSRF rules (API design 18.4): 422 URL_NOT_ALLOWED or URL_FETCH_FAILED, 5 tries a minute; the answer is a Ready file of purpose 11',
  })
  @Post('import-from-url')
  async importFromUrl(
    @CurrentPrincipal() principal: Principal,
    @Body() body: ImportFromUrlDto,
  ): Promise<ApiResult<FileResource>> {
    return ApiResult.created(await this.files.importFromUrl(principal, body));
  }

  @Policy({
    roles: UPLOADERS,
    scope: 'society',
    operationId: 'FIL-02',
    rule: 'Only the uploader confirms; the server reads the stored file and checks its size and first bytes',
  })
  @Post(':fileId/confirm')
  confirm(
    @CurrentPrincipal() principal: Principal,
    @Param('fileId', UuidParamPipe) fileId: string,
  ): Promise<FileResource> {
    return this.files.confirm(principal, fileId);
  }

  @Policy({
    roles: [...ADMINS, RoleCode.TeacherStaff, RoleCode.StudentParent],
    scope: 'society',
    operationId: 'FIL-03',
    rule: 'An Owner or Admin of the file’s Institution, or a teacher for a file the owning module lets them open (their own photo and staff documents, the photos of the students they teach), or a parent for the photo or a document of their own child (404 for any other file, 403 CHILD_ACCESS_BLOCKED for a blocked child), gets a five-minute link; document purposes are audited',
  })
  @Get(':fileId/download')
  download(
    @CurrentPrincipal() principal: Principal,
    @Param('fileId', UuidParamPipe) fileId: string,
  ): Promise<DownloadTicket> {
    return this.files.download(principal, fileId);
  }
}
