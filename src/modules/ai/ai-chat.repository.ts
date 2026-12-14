import { Injectable } from '@nestjs/common';
import { sql, type Insertable, type Selectable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { AiChatMessagesTable } from './ai.tables.js';

export type AiChatMessageRow = Selectable<AiChatMessagesTable>;

/** Queries on `ai_chat_messages`; every one runs in the caller's transaction, under row-level security. */
@Injectable()
export class AiChatRepository {
  /** The messages of one account about one child on an India day, in the order they were written. */
  messagesOn(
    tx: Tx,
    studentId: string,
    userId: string,
    chatDate: string,
  ): Promise<AiChatMessageRow[]> {
    return tx
      .selectFrom('ai_chat_messages')
      .selectAll()
      .where('chat_date', '=', chatDate)
      .where('student_id', '=', studentId)
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
  }

  /**
   * The questions answered about a child on an India day, by every guardian: the daily limit is the child's. A
   * definer function reads the usage log for a child of the caller and answers the number alone.
   */
  async questionsOn(tx: Tx, studentId: string, chatDate: string): Promise<number> {
    const { rows } = await sql<{
      asked: number;
    }>`select ai_questions_today(${studentId}, ${chatDate}::date) as asked`.execute(tx);
    return rows[0]!.asked;
  }

  /**
   * Holds a place for a question about to be answered, if the child's daily limit and the school's monthly cap still
   * allow it. The definer function counts the answered questions and the places held under a lock on the child and on
   * the school, so questions started together cannot all pass. `refused` says which limit stopped it.
   */
  async reserve(
    tx: Tx,
    request: {
      id: string;
      studentId: string;
      chatDate: string;
      monthStart: string;
      dailyLimit: number;
      monthlyCap: number;
      ttlSeconds: number;
    },
  ): Promise<{ refused: 'daily' | 'monthly' | null; askedToday: number }> {
    const { rows } = await sql<{ outcome: string; asked_today: number }>`
      select outcome, asked_today from ai_reserve_question(${request.id}::uuid, ${request.studentId}::uuid,
        ${request.chatDate}::date, ${request.monthStart}::date, ${request.dailyLimit}, ${request.monthlyCap},
        ${request.ttlSeconds})
    `.execute(tx);
    const row = rows[0]!;
    return {
      refused: row.outcome === 'ok' ? null : (row.outcome as 'daily' | 'monthly'),
      askedToday: row.asked_today,
    };
  }

  /**
   * Claims the notice that this Institution's questions reached `level` percent of the cap in this month: true for the
   * one question that wins the claim and must send it, false for every other (migration 0082).
   */
  async claimCapNotice(
    tx: Tx,
    studentId: string,
    monthStart: string,
    level: number,
  ): Promise<boolean> {
    const { rows } = await sql<{ claimed: boolean }>`
      select ai_claim_cap_notice(${studentId}::uuid, ${monthStart}::date, ${level}::smallint) as claimed
    `.execute(tx);
    return rows[0]!.claimed;
  }

  /** Gives the place back, in the transaction that records the call (or alone when the call cannot be recorded). */
  async release(tx: Tx, reservationId: string): Promise<void> {
    await sql`select ai_release_question(${reservationId}::uuid)`.execute(tx);
  }

  /** The question and its answer of one call, stored once the answer is complete. */
  async insertPair(tx: Tx, rows: readonly NewAiChatMessage[]): Promise<void> {
    await tx
      .insertInto('ai_chat_messages')
      .values([...rows])
      .execute();
  }

  /**
   * One call to the model, written to the usage log and added to the Institution's day by the definer function
   * (the app role cannot write those tables, DDD 9.11). Only an answered call counts as a question.
   */
  async recordCall(tx: Tx, call: AiCallRecord): Promise<void> {
    await sql`
      select ai_record_call(${call.studentId}, ${call.usageDate}::date, ${call.model}, ${call.promptVersion}::smallint,
        ${call.inputTokens}, ${call.outputTokens}, ${call.costInr}, ${call.outcome}::smallint, ${call.at})
    `.execute(tx);
  }
}

export type NewAiChatMessage = Insertable<AiChatMessagesTable>;

export interface AiCallRecord {
  studentId: string;
  /** The India date of the call. */
  usageDate: string;
  model: string;
  promptVersion: number;
  inputTokens: number;
  outputTokens: number;
  costInr: number;
  /** `AiCallOutcome`. */
  outcome: number;
  at: Date;
}
