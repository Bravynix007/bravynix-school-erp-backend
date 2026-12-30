import type { AiAnswerPart } from './ai-answer.js';
import { AiSender } from './ai.rules.js';
import type { AiChatMessageRow } from './ai-chat.repository.js';

/** One message of today's chat (API design 10.23a). */
export interface AiMessageResource {
  id: string;
  /** `user` or `assistant`. */
  sender: 'user' | 'assistant';
  content: string;
  /** The parts of a learning answer, which `content` says in plain words; `null` for everything else. */
  parts: AiAnswerPart[] | null;
  createdAt: string;
}

/** AI-01: today's chat of the caller about one child, and what is left of the day's questions. */
export interface AiConversationResource {
  /** The India date; the chat is gone after midnight there. */
  date: string;
  messages: AiMessageResource[];
  dailyLimit: number;
  remainingToday: number;
}

/** AI-02: two or three questions to tap. */
export interface AiSuggestionsResource {
  suggestions: string[];
}

export const aiMessageResource = (row: AiChatMessageRow): AiMessageResource => ({
  id: row.id,
  sender: row.sender === AiSender.user ? 'user' : 'assistant',
  content: row.content,
  parts: row.parts,
  createdAt: row.created_at.toISOString(),
});
