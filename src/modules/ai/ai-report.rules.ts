import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import { fieldError } from '../../common/validation/field-error.js';
import { AiReportReason, AiReportStatus, AiSender } from './ai.rules.js';

/** A reporter's comment and Super Admin's resolution note (API design 10.25, 10.28). */
export const MAX_REPORT_COMMENT = 1000;
export const MAX_RESOLUTION_NOTE = 2000;

/** "Other" needs a comment, so the report says what was wrong (API design 10.25): 400 `REQUIRED` on `comment`. */
export function requireComment(reason: number, comment: string | undefined): void {
  if (reason === AiReportReason.other && (comment === undefined || comment.trim() === '')) {
    throw AppException.validation([fieldError('comment', FieldErrorCode.REQUIRED)]);
  }
}

/**
 * What Super Admin may do to a report (API design 10.28): New to In review, New or In review to Resolved. Resolved is
 * final, and staying where it is is no move (409 `INVALID_STATE`).
 */
export function requireMove(from: number, to: number): void {
  const allowed =
    (from === AiReportStatus.new &&
      (to === AiReportStatus.inReview || to === AiReportStatus.resolved)) ||
    (from === AiReportStatus.inReview && to === AiReportStatus.resolved);
  if (!allowed) throw AppException.conflict(ErrorCode.INVALID_STATE);
}

/** Resolving needs a note and nothing else takes one: 400 `REQUIRED` or `FIELD_NOT_ALLOWED` on `resolutionNote`. */
export function requireResolutionNote(to: number, note: string | undefined): void {
  const resolving = to === AiReportStatus.resolved;
  if (resolving && (note === undefined || note.trim() === '')) {
    throw AppException.validation([fieldError('resolutionNote', FieldErrorCode.REQUIRED)]);
  }
  if (!resolving && note !== undefined) {
    throw AppException.validation([fieldError('resolutionNote', FieldErrorCode.FIELD_NOT_ALLOWED)]);
  }
}

/** One message of the day's chat as a report keeps it. */
export interface ChatCopyMessage {
  id: string;
  sender: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

/**
 * The day's chat up to and including the reported answer, in order (PRD decision 23). Answers `undefined` when the
 * message is not in the chat, or is the parent's own question: only an answer can be reported.
 */
export function chatCopyUpTo(
  messages: readonly { id: string; sender: number; content: string; created_at: Date }[],
  answerId: string,
): ChatCopyMessage[] | undefined {
  const at = messages.findIndex((message) => message.id === answerId);
  if (at < 0 || messages[at]!.sender !== AiSender.assistant) return undefined;
  return messages.slice(0, at + 1).map((message) => ({
    id: message.id,
    sender: message.sender === AiSender.user ? 'user' : 'assistant',
    content: message.content,
    createdAt: message.created_at.toISOString(),
  }));
}

/** What a reason is called in a notice and an email. */
export function reasonLabel(reason: number): string {
  switch (reason) {
    case AiReportReason.wrongAnswer:
      return 'Wrong answer';
    case AiReportReason.unsafe:
      return 'Suspicious or unsafe';
    default:
      return 'Other';
  }
}
