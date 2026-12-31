import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { newId } from '../../common/ids/ids.js';
import { Clock } from '../../common/time/clock.js';
import { AppConfig } from '../../config/app-config.js';
import { DatabaseService, type TenantContext } from '../../platform/database/index.js';
import { GrantDirectory } from '../../platform/identity/index.js';
import { Notifications } from '../../platform/notifications/index.js';
import { ChildContexts, InstitutionDirectory } from '../../platform/tenancy/index.js';
import { AnswerStream, type AiAnswerPart } from './ai-answer.js';
import { capNotice } from './ai-cap.notice.js';
import { AiBlocked, AiModel, type AiHistoryMessage, type AiModelRequest } from './ai-model.js';
import { AiChatRepository } from './ai-chat.repository.js';
import { historyOf, PROMPT_VERSION, systemPrompt } from './ai-prompt.js';
import { AiSettingsRepository } from './ai-settings.repository.js';
import {
  AiCallOutcome,
  AiSender,
  capLevelsReached,
  estimateCostInr,
  monthStartOf,
  remainingQuestions,
  secondsUntilIstMidnight,
  secondsUntilIstNextMonth,
} from './ai.rules.js';
import { renderSummary, suggestionsOf } from './child-summary.rules.js';
import { ChildSummaryService } from './child-summary.service.js';

/** Everything an accepted question needs to be answered: what the checks read, and the ids the answer will have. */
export interface PreparedQuestion {
  studentId: string;
  personId: string;
  question: string;
  tenant: TenantContext;
  societyId: string;
  institutionId: string;
  /** The India date the question was asked on. */
  today: string;
  startedAt: Date;
  system: string;
  history: AiHistoryMessage[];
  suggestions: string[];
  /** The questions answered about the child today before this one. */
  askedBefore: number;
  dailyLimit: number;
  /** The place held for this question until its call is recorded (migration 0080). */
  reservationId: string;
  questionId: string;
  answerId: string;
}

/** What AI-03 ends with (API design 10.24). */
export interface AnsweredQuestion {
  question: { id: string; content: string; createdAt: string };
  answer: { id: string; content: string; parts: AiAnswerPart[] | null; createdAt: string };
  suggestions: string[];
  remainingToday: number;
}

/** The phone went away: the call to the model was cancelled and nothing is stored for the question. */
export class AiCancelled extends Error {
  constructor() {
    super('The question was cancelled by the phone');
  }
}

/**
 * AI-03 (API design 10.24): the checks that come before an answer, and the answer itself. The refusals are ordinary
 * errors thrown before anything streams, so a phone needs no special case for them; what fails once the answer is
 * running is `AI_UNAVAILABLE`, which the stream says in an `error` event.
 */
@Injectable()
export class AiAskService {
  private readonly log = new Logger(AiAskService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly children: ChildContexts,
    private readonly chat: AiChatRepository,
    private readonly settings: AiSettingsRepository,
    private readonly summary: ChildSummaryService,
    private readonly model: AiModel,
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly grants: GrantDirectory,
    private readonly institutions: InstitutionDirectory,
    private readonly notifications: Notifications,
  ) {}

  /**
   * 404 for a child that is not theirs, 403 `CHILD_ACCESS_BLOCKED`, 423 `SECTION_BLOCKED`; 503 `AI_PAUSED` while the
   * platform pauses the assistant; 403 `AI_DISABLED` when Super Admin switched it off for the Institution; 429
   * `AI_DAILY_LIMIT` after the child's questions of the day; 429 `AI_MONTHLY_LIMIT` when the Institution's questions
   * this month reach its cap. A refused question is not counted and nothing is stored.
   */
  async prepare(
    principal: Principal,
    studentId: string,
    question: string,
  ): Promise<PreparedQuestion> {
    const context = await this.children.of(principal, studentId);
    const { env } = this.config;
    if (env.AI_PAUSED) {
      throw new AppException(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.AI_PAUSED, {
        retryAfterSeconds: 300,
      });
    }
    const startedAt = this.clock.now();
    const today = this.clock.todayIst();
    // The school's settings and usage are read for the child's school: the parent's tenant gains its Society and
    // Institution, after the child was checked.
    const school: TenantContext = {
      ...context.tenant,
      societyId: context.societyId,
      institutionIds: [context.institutionId],
    };
    const read = await this.database.transaction(school, async (tx) => ({
      settings: await this.settings.settingsOf(tx, context.institutionId),
      chat: await this.chat.messagesOn(tx, studentId, principal.personId, today),
    }));
    if (read.settings?.aiEnabled === false) throw AppException.forbidden(ErrorCode.AI_DISABLED);
    const dailyLimit = env.AI_DAILY_QUESTION_LIMIT;
    // The checks and the place held are one step under a lock, so questions that start together cannot all pass
    // (migration 0080). A place is held from here until the call is recorded.
    const reservationId = newId();
    const reserved = await this.database.transaction(school, (tx) =>
      this.chat.reserve(tx, {
        id: reservationId,
        studentId,
        chatDate: today,
        monthStart: monthStartOf(today),
        dailyLimit,
        monthlyCap: read.settings?.monthlyQuestionCap ?? env.AI_DEFAULT_MONTHLY_QUESTIONS,
        ttlSeconds: Math.ceil(env.AI_TIMEOUT_MS / 1000) + 30,
      }),
    );
    if (reserved.refused === 'daily') {
      throw new AppException(HttpStatus.TOO_MANY_REQUESTS, ErrorCode.AI_DAILY_LIMIT, {
        retryAfterSeconds: secondsUntilIstMidnight(startedAt),
      });
    }
    if (reserved.refused === 'monthly') {
      throw new AppException(HttpStatus.TOO_MANY_REQUESTS, ErrorCode.AI_MONTHLY_LIMIT, {
        retryAfterSeconds: secondsUntilIstNextMonth(startedAt),
      });
    }
    let facts;
    try {
      facts = await this.summary.factsOf(principal, studentId);
    } catch (error) {
      await this.release(context.tenant, reservationId);
      throw error;
    }
    return {
      studentId,
      personId: principal.personId,
      question,
      tenant: context.tenant,
      societyId: context.societyId,
      institutionId: context.institutionId,
      today,
      startedAt,
      system: systemPrompt(renderSummary(facts)),
      history: historyOf(read.chat),
      suggestions: suggestionsOf(facts),
      askedBefore: reserved.askedToday,
      dailyLimit,
      reservationId,
      questionId: newId(),
      answerId: newId(),
    };
  }

  /**
   * Asks the model and sends the answer on through `onDelta`: word by word, and for a learning answer part by part,
   * each part through `onPart` just before its words (`AnswerStream`). Stores both messages and the call once
   * the answer is complete. `signal` aborts when the phone disconnects: the call to the provider is cancelled, the call
   * is logged as cancelled and the question does not count (`AiCancelled`). A provider error, an empty answer or
   * more than `AI_TIMEOUT_MS` is `AI_UNAVAILABLE` (503): logged as failed, not counted, nothing stored. When the provider
   * blocks for safety before anything has gone to the phone, the answer is where to turn for help.
   */
  async answer(
    prepared: PreparedQuestion,
    signal: AbortSignal,
    onDelta: (text: string) => void,
    onPart: (part: AiAnswerPart) => void,
  ): Promise<AnsweredQuestion> {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(this.config.env.AI_TIMEOUT_MS)]);
    let tokens = { input: 0, output: 0 };
    let reading: AnswerStream;
    try {
      const read = await this.read(
        {
          system: prepared.system,
          history: prepared.history,
          question: prepared.question,
          signal: limit,
        },
        onDelta,
        onPart,
      );
      reading = read.reading;
      tokens = read.tokens;
      if (reading.text.trim() === '') throw new Error('The model answered nothing');
    } catch (error) {
      if (signal.aborted) {
        await this.record(prepared, AiCallOutcome.cancelled, tokens);
        throw new AiCancelled();
      }
      this.log.warn(`The model could not answer: ${String(error)}`);
      await this.record(prepared, AiCallOutcome.failed, tokens);
      throw new AppException(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.AI_UNAVAILABLE, {
        retryAfterSeconds: 5,
      });
    }
    const question = {
      id: prepared.questionId,
      content: prepared.question,
      createdAt: prepared.startedAt,
    };
    const answeredAt = new Date(
      Math.max(this.clock.now().getTime(), prepared.startedAt.getTime() + 1),
    );
    const { content, parts } = reading;
    const answer = { id: prepared.answerId, content, parts, createdAt: answeredAt };
    await this.database.transaction(prepared.tenant, async (tx) => {
      const row = (
        message: { id: string; content: string; createdAt: Date },
        sender: number,
        input: number | null,
        output: number | null,
      ) => ({
        id: message.id,
        chat_date: prepared.today,
        created_at: message.createdAt,
        society_id: prepared.societyId,
        institution_id: prepared.institutionId,
        student_id: prepared.studentId,
        user_id: prepared.personId,
        sender,
        content: message.content,
        input_tokens: input,
        output_tokens: output,
      });
      await this.chat.insertPair(tx, [
        row(question, AiSender.user, null, null),
        {
          ...row(answer, AiSender.assistant, tokens.input, tokens.output),
          ...(parts === null ? {} : { parts: JSON.stringify(parts) }),
        },
      ]);
      await this.chat.recordCall(
        tx,
        this.call(prepared, AiCallOutcome.answered, tokens, answeredAt),
      );
      await this.chat.release(tx, prepared.reservationId);
    });
    await this.noticeCaps(prepared, answeredAt);
    return {
      question: { ...question, createdAt: question.createdAt.toISOString() },
      answer: { ...answer, createdAt: answeredAt.toISOString() },
      suggestions: prepared.suggestions,
      remainingToday: remainingQuestions(prepared.dailyLimit, prepared.askedBefore + 1),
    };
  }

  /** The model's answer, read into its words and parts as it arrives, with the tokens the call used. */
  private async read(
    request: AiModelRequest,
    onDelta: (text: string) => void,
    onPart: (part: AiAnswerPart) => void,
  ): Promise<{ reading: AnswerStream; tokens: { input: number; output: number } }> {
    const reading = new AnswerStream(onDelta, onPart);
    try {
      const result = await this.model.stream(request, (text) => reading.push(text));
      reading.end(result.cut);
      return { reading, tokens: { input: result.inputTokens, output: result.outputTokens } };
    } catch (error) {
      // Blocked with part of an answer on the screen is a failure, not half a lesson followed by helplines. With nothing
      // shown, whatever the model had begun is left behind and the person is told where to turn.
      if (!(error instanceof AiBlocked) || reading.started) throw error;
      const instead = new AnswerStream(onDelta, onPart);
      instead.push(error.answer);
      instead.end();
      return { reading: instead, tokens: { input: error.inputTokens, output: error.outputTokens } };
    }
  }

  /**
   * After an answer is stored: tells the Owners and Admins, once, that the school's questions this month reached 80%
   * and then all of its cap (API design 10.28a). A question that crosses a line claims its notice, and the others find
   * it claimed, so one notice goes out whatever the order of answers. The answer is already stored, so a failure here
   * is logged and changes nothing for the parent.
   */
  private async noticeCaps(prepared: PreparedQuestion, at: Date): Promise<void> {
    try {
      const school: TenantContext = {
        ...prepared.tenant,
        societyId: prepared.societyId,
        institutionIds: [prepared.institutionId],
      };
      const month = monthStartOf(prepared.today);
      const levels = await this.database.transaction(school, async (tx) => {
        const settings = await this.settings.settingsOf(tx, prepared.institutionId);
        const cap = settings?.monthlyQuestionCap ?? this.config.env.AI_DEFAULT_MONTHLY_QUESTIONS;
        const used = await this.settings.questionsBetween(
          tx,
          prepared.institutionId,
          month,
          prepared.today,
        );
        return capLevelsReached(used, cap);
      });
      if (levels.length === 0) return;
      // Asked before the claiming transaction opens: the read takes a connection of its own.
      const admins = await this.grants.adminIdsOf(prepared.societyId, prepared.institutionId);
      await this.database.transaction(school, async (tx) => {
        for (const level of levels) {
          if (!(await this.chat.claimCapNotice(tx, prepared.studentId, month, level))) continue;
          const names = await this.institutions.names(tx, [prepared.institutionId]);
          await this.notifications.notify(
            tx,
            capNotice(
              {
                societyId: prepared.societyId,
                institutionId: prepared.institutionId,
                institutionName: names.get(prepared.institutionId)?.name ?? '',
                month,
                level,
                at,
              },
              admins,
            ),
            prepared.personId,
          );
        }
      });
    } catch (error) {
      this.log.warn(`The notice of the school's AI limit could not be sent: ${String(error)}`);
    }
  }

  private call(
    prepared: PreparedQuestion,
    outcome: number,
    tokens: { input: number; output: number },
    at: Date,
  ) {
    return {
      studentId: prepared.studentId,
      usageDate: prepared.today,
      model: this.model.name,
      promptVersion: PROMPT_VERSION,
      inputTokens: tokens.input,
      outputTokens: tokens.output,
      costInr: estimateCostInr(tokens.input, tokens.output),
      outcome,
      at,
    };
  }

  /**
   * A failed or cancelled call goes in the log, and gives its place back in the same transaction; if even that fails,
   * the place is given back alone (it would expire on its own), and the answer's own error is the one that counts.
   */
  private async record(
    prepared: PreparedQuestion,
    outcome: number,
    tokens: { input: number; output: number },
  ): Promise<void> {
    try {
      await this.database.transaction(prepared.tenant, async (tx) => {
        await this.chat.recordCall(tx, this.call(prepared, outcome, tokens, this.clock.now()));
        await this.chat.release(tx, prepared.reservationId);
      });
    } catch (error) {
      this.log.warn(`The call could not be logged: ${String(error)}`);
      await this.release(prepared.tenant, prepared.reservationId);
    }
  }

  private async release(tenant: TenantContext, reservationId: string): Promise<void> {
    try {
      await this.database.transaction(tenant, (tx) => this.chat.release(tx, reservationId));
    } catch (error) {
      this.log.warn(`A place held for a question could not be given back: ${String(error)}`);
    }
  }
}
