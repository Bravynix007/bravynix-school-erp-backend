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
