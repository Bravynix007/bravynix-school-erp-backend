import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { Clock } from '../../common/time/clock.js';
import { AppConfig } from '../../config/app-config.js';
import { DatabaseService } from '../../platform/database/index.js';
import { ChildContexts } from '../../platform/tenancy/index.js';
import { AiChatRepository } from './ai-chat.repository.js';
import { remainingQuestions } from './ai.rules.js';
import {
  aiMessageResource,
  type AiConversationResource,
  type AiSuggestionsResource,
} from './ai.resource.js';
import { suggestionsOf } from './child-summary.rules.js';
import { ChildSummaryService } from './child-summary.service.js';

/** The reads of the assistant (PRD 7.15): today's chat and the questions to tap. Asking is AI-03. */
@Injectable()
export class AiService {
  constructor(
    private readonly database: DatabaseService,
    private readonly children: ChildContexts,
    private readonly chat: AiChatRepository,
    private readonly summary: ChildSummaryService,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  /**
   * AI-01: the caller's chat about their child today (India time; yesterday's is already gone), oldest first, and the
   * questions that are left of the day's limit (the child's, over every guardian). 404 for a child that is not
   * theirs, 403 `CHILD_ACCESS_BLOCKED`.
   */
  async today(principal: Principal, studentId: string): Promise<AiConversationResource> {
    const context = await this.children.of(principal, studentId);
    const date = this.clock.todayIst();
    const { rows, asked } = await this.database.transaction(context.tenant, async (tx) => ({
      rows: await this.chat.messagesOn(tx, studentId, principal.personId, date),
      asked: await this.chat.questionsOn(tx, studentId, date),
    }));
    const dailyLimit = this.config.env.AI_DAILY_QUESTION_LIMIT;
    return {
      date,
      messages: rows.map(aiMessageResource),
      dailyLimit,
      remainingToday: remainingQuestions(dailyLimit, asked),
    };
  }

  /** AI-02: two or three questions that fit the child's data today, from rules, with no call to the model. */
  async suggestions(principal: Principal, studentId: string): Promise<AiSuggestionsResource> {
    return { suggestions: suggestionsOf(await this.summary.factsOf(principal, studentId)) };
  }
}
