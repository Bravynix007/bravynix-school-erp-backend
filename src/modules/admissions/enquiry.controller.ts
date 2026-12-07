import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import {
  CreateEnquiryDto,
  FollowUpDto,
  ListEnquiriesQueryDto,
  UpdateEnquiryDto,
} from './enquiry.dto.js';
import type { EnquiryResource } from './enquiry.resource.js';
import { EnquiryService, type StudentDraft } from './enquiry.service.js';

const ADMINS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];
const READERS = [...ADMINS, RoleCode.TeacherStaff];

/** ADM-01 to ADM-07 (API design 10.29, PRD 7.13): admission enquiries and their follow-up. */
@ApiTags('Admissions')
@Controller('admission-enquiries')
export class EnquiryController {
  constructor(private readonly enquiries: EnquiryService) {}

  @Policy({
    roles: READERS,
    scope: 'institution',
    operationId: 'ADM-01',
    rule: 'The enquiries of the Institutions the caller reaches, a page at a time, with year, status and search filters; a Teacher or Staff member sees only the enquiries assigned to them',
  })
  @Get()
  list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: ListEnquiriesQueryDto,
  ): Promise<ApiResult<EnquiryResource[]>> {
    return this.enquiries.list(principal, query);
  }

  @Policy({
    roles: ADMINS,
    scope: 'institution',
    operationId: 'ADM-02',
    rule: 'Adds an enquiry (quick add or full) to an Institution the caller administers; the number is generated; always New',
  })
  @Post()
  async create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateEnquiryDto,
  ): Promise<ApiResult<EnquiryResource>> {
    return ApiResult.created(await this.enquiries.create(principal, body));
  }

  @Policy({
    roles: READERS,
    scope: 'institution',
    operationId: 'ADM-03',
    rule: 'One enquiry; a Teacher or Staff member only when it is assigned to them (404 otherwise)',
  })
  @Get(':enquiryId')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('enquiryId', UuidParamPipe) enquiryId: string,
  ): Promise<EnquiryResource> {
    return this.enquiries.get(principal, enquiryId);
  }

  @Policy({
    roles: ADMINS,
    scope: 'institution',
    operationId: 'ADM-04',
    rule: 'Changes any field of an enquiry of an Institution the caller administers; versioned; 409 ENQUIRY_ALREADY_CONVERTED once it is a student',
  })
  @Patch(':enquiryId')
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('enquiryId', UuidParamPipe) enquiryId: string,
    @Body() body: UpdateEnquiryDto,
  ): Promise<EnquiryResource> {
    return this.enquiries.update(principal, enquiryId, body);
  }

  @Policy({
    roles: READERS,
    scope: 'institution',
    operationId: 'ADM-05',
    rule: 'Records status, follow-up date and remarks; a Teacher or Staff member only on an enquiry assigned to them (404 otherwise); versioned; the date is today or later while the status is open',
  })
  @HttpCode(HttpStatus.OK)
  @Post(':enquiryId/follow-up')
  followUp(
    @CurrentPrincipal() principal: Principal,
    @Param('enquiryId', UuidParamPipe) enquiryId: string,
    @Body() body: FollowUpDto,
  ): Promise<EnquiryResource> {
    return this.enquiries.followUp(principal, enquiryId, body);
  }

  @Policy({
    roles: ADMINS,
    scope: 'institution',
    operationId: 'ADM-06',
    rule: 'Deactivates an enquiry of an Institution the caller administers; nothing is deleted; 409 ENQUIRY_ALREADY_CONVERTED once it is a student',
  })
  @Delete(':enquiryId')
  deactivate(
    @CurrentPrincipal() principal: Principal,
    @Param('enquiryId', UuidParamPipe) enquiryId: string,
  ): Promise<{ id: string; status: 0 }> {
    return this.enquiries.deactivate(principal, enquiryId);
  }

  @Policy({
    roles: ADMINS,
    scope: 'institution',
    operationId: 'ADM-07',
    rule: 'The Add Student form (STU-02) pre-filled from an Admitted enquiry; 422 ENQUIRY_NOT_ADMITTED, 409 ENQUIRY_ALREADY_CONVERTED',
  })
  @Get(':enquiryId/student-draft')
  studentDraft(
    @CurrentPrincipal() principal: Principal,
    @Param('enquiryId', UuidParamPipe) enquiryId: string,
  ): Promise<StudentDraft> {
    return this.enquiries.studentDraft(principal, enquiryId);
  }
}
