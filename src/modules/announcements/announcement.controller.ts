import { Body, Controller, Get, Headers, Post } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { IDEMPOTENCY_HEADER } from '../../platform/idempotency/index.js';
import { SendAnnouncementDto } from './announcement.dto.js';
import {
  AnnouncementService,
  type AudiencesResource,
  type SentAnnouncement,
} from './announcement.service.js';

const SENDERS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin, RoleCode.TeacherStaff];

/** ANN-01 and ANN-02 (API design 9.1): announcements from admins and teachers. */
@ApiTags('Announcements')
@Controller('announcements')
export class AnnouncementController {
  constructor(private readonly announcements: AnnouncementService) {}

  @Policy({
    roles: SENDERS,
    scope: 'society',
    operationId: 'ANN-02',
    rule: 'The audience types the caller’s role may send to, and the Institutions (an Owner: all of them at once) and, for a teacher, the sections they lead or teach and may name',
  })
  @Get('audiences')
  audiences(@CurrentPrincipal() principal: Principal): Promise<AudiencesResource> {
    return this.announcements.audiences(principal);
  }

  @Policy({
    roles: SENDERS,
    scope: 'society',
    operationId: 'ANN-01',
    rule: 'Sends a one-way announcement or a Notify message to an audience the role may send to, and writes the notice of every receiver in the same transaction; needs an Idempotency-Key; 403 AUDIENCE_NOT_ALLOWED; 404 for an Institution, section, student or staff member the caller does not reach; the sender is not told of their own message',
  })
  @ApiHeader({ name: IDEMPOTENCY_HEADER, required: true, description: 'A UUID; a retry reuses it' })
  @Post()
  send(
    @CurrentPrincipal() principal: Principal,
    @Headers(IDEMPOTENCY_HEADER) key: string | string[] | undefined,
    @Body() body: SendAnnouncementDto,
  ): Promise<ApiResult<SentAnnouncement>> {
    return this.announcements.send(principal, key, body);
  }
}
