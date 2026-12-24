import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { superAdminPolicy } from '../../common/auth/platform-policy.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { IDEMPOTENCY_HEADER } from '../../platform/idempotency/index.js';
import { ListPlatformMessagesQueryDto, SendPlatformMessageDto } from './platform-message.dto.js';
import {
  PlatformMessageService,
  type PlatformMessageResource,
  type SentPlatformMessage,
} from './platform-message.service.js';

/** PLT-55 and PLT-56 (API design 10.4h): Super Admin's messages to every school. */
@ApiTags('Platform: Messages')
@Controller('platform/messages')
export class PlatformMessageController {
  constructor(private readonly messages: PlatformMessageService) {}

  @superAdminPolicy(
    'PLT-55',
    'Sends a one-way message to the Owners, the staff or everyone including parents of every active Society; needs an Idempotency-Key',
  )
  @ApiHeader({ name: IDEMPOTENCY_HEADER, required: true, description: 'A UUID; a retry reuses it' })
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  send(
    @CurrentPrincipal() principal: Principal,
    @Headers(IDEMPOTENCY_HEADER) key: string | string[] | undefined,
    @Body() body: SendPlatformMessageDto,
  ): Promise<ApiResult<SentPlatformMessage>> {
    return this.messages.send(principal, key, body);
  }

  @superAdminPolicy('PLT-56', 'Lists the messages sent to every school, newest first')
  @Get()
  list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: ListPlatformMessagesQueryDto,
  ): Promise<ApiResult<PlatformMessageResource[]>> {
    return this.messages.list(principal, query);
  }
}
