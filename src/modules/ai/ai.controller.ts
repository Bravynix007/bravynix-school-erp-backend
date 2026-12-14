import { Body, Controller, Get, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import type { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { RawResponse } from '../../common/http/raw-response.decorator.js';
import { message } from '../../common/i18n/messages.js';
import { RequestContext } from '../../common/request-context/request-context.js';
import { AiAskService, AiCancelled } from './ai-ask.service.js';
import { ReportAnswerDto } from './ai-report.dto.js';
import { AiReportService } from './ai-report.service.js';
import { AiChildQueryDto, AskQuestionDto } from './ai.dto.js';
import type { AiConversationResource, AiSuggestionsResource } from './ai.resource.js';
import { AiService } from './ai.service.js';

/** AI-01 to AI-04 (API design 10.23a to 10.25): the assistant's chat of today, its suggested questions, asking it, and reporting an answer. */
@ApiTags('AI assistant')
@Controller('ai')
export class AiController {
  constructor(
    private readonly ai: AiService,
    private readonly asking: AiAskService,
    private readonly reports: AiReportService,
  ) {}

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

  @Policy({
    roles: [RoleCode.StudentParent],
    scope: 'institution',
    operationId: 'AI-03',
    rule: 'Asks the assistant a question about the caller’s own child and streams the answer word by word (text/event-stream: start, delta, done, error); refused before the stream with 404 for another child, 403 CHILD_ACCESS_BLOCKED, 403 AI_DISABLED, 429 AI_DAILY_LIMIT, 429 AI_MONTHLY_LIMIT, 503 AI_PAUSED; a failed answer is an error event AI_UNAVAILABLE and does not count',
  })
  // The answer is a stream of events, not an envelope; every refusal before it is still the ordinary error envelope.
  @RawResponse()
  @Post('messages')
  async ask(
    @CurrentPrincipal() principal: Principal,
    @Body() body: AskQuestionDto,
    @Res() res: Response,
  ): Promise<void> {
    const prepared = await this.asking.prepare(principal, body.studentId, body.message);
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    // A proxy in front must not hold the words back until the answer is whole.
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const phoneGone = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) phoneGone.abort();
    });
    const send = (event: string, data: unknown) => {
      if (!res.destroyed && !res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };
    send('start', { questionId: prepared.questionId });
    try {
      const answered = await this.asking.answer(prepared, phoneGone.signal, (text) =>
        send('delta', { text }),
      );
      send('done', answered);
    } catch (error) {
      if (!(error instanceof AiCancelled)) {
        const code = error instanceof AppException ? error.code : ErrorCode.AI_UNAVAILABLE;
        send('error', { code, message: message(code, RequestContext.current()?.language) });
      }
    }
    res.end();
  }

  @Policy({
    roles: [RoleCode.StudentParent],
    scope: 'institution',
    operationId: 'AI-04',
    rule: 'Reports an answer from the caller’s own chat of today about their own child, with a reason and a comment (required for Other); copies the chat up to the answer into the report, tells the Owners and Admins in scope by notice and every Super Admin by email; 404 for another child or a message that is not an answer in today’s chat; 409 ALREADY_REPORTED',
  })
  @Post('reports')
  report(
    @CurrentPrincipal() principal: Principal,
    @Body() body: ReportAnswerDto,
  ): Promise<ApiResult<{ id: string; reportStatus: number; createdAt: string }>> {
    return this.reports.report(principal, body);
  }
}
