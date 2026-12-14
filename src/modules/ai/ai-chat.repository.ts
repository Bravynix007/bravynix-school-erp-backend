import { Injectable } from '@nestjs/common';
import type { Selectable } from 'kysely';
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
}
