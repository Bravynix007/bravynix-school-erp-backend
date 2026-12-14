import { Injectable } from '@nestjs/common';
import { sql, type Selectable } from 'kysely';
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
}
