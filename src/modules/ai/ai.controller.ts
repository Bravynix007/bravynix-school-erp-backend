import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import { AiChildQueryDto } from './ai.dto.js';
import type { AiConversationResource, AiSuggestionsResource } from './ai.resource.js';
import { AiService } from './ai.service.js';

/** AI-01 and AI-02 (API design 10.23a): the assistant's chat of today and its suggested questions. */
@ApiTags('AI assistant')
@Controller('ai')
export class AiController {
  constructor(private readonly ai: AiService) {}

  @Policy({
    roles: [RoleCode.StudentParent],
    scope: 'institution',
    operationId: 'AI-01',
    rule: 'The caller’s own chat about their child today, oldest first, with the daily limit and what is left of it; a parent reads their own child only (404 for any other, 403 CHILD_ACCESS_BLOCKED for a blocked child)',
  })
  @Get('conversations/today')
  today(
    @CurrentPrincipal() principal: Principal,
    @Query() query: AiChildQueryDto,
  ): Promise<AiConversationResource> {
    return this.ai.today(principal, query.studentId);
  }

  @Policy({
    roles: [RoleCode.StudentParent],
    scope: 'institution',
    operationId: 'AI-02',
    rule: 'Two or three questions to tap for the caller’s own child, from rules over the child’s data with no call to the model: a fee question only when an instalment is due, overdue or within a week, an exam question only when an exam is within a week, and always one general question',
  })
  @Get('suggestions')
  suggestions(
    @CurrentPrincipal() principal: Principal,
    @Query() query: AiChildQueryDto,
  ): Promise<AiSuggestionsResource> {
    return this.ai.suggestions(principal, query.studentId);
  }
}
