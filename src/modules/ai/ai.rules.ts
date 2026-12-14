/** Who asked, and who answered (`ai_chat_messages.sender`, DDD 9.11). */
export const AiSender = { user: 1, assistant: 2 } as const;

/** Why an answer was reported (`ai_reports.reason`, PRD 7.15). */
export const AiReportReason = { wrongAnswer: 1, unsafe: 2, other: 3 } as const;

/** Where a report stands (`ai_reports.report_status`); only Super Admin moves it (PRD decision 22). */
export const AiReportStatus = { new: 1, inReview: 2, resolved: 3 } as const;

/** How a call to the model ended (`ai_usage_events.call_outcome`). */
export const AiCallOutcome = { answered: 1, failed: 2, cancelled: 3 } as const;

/** A question may be this long (API design 10.24, Proposed; the stored limit is 4,000). */
export const MAX_QUESTION_LENGTH = 1000;

/** How many more questions a parent account may ask about a child today, never below zero. */
export const remainingQuestions = (dailyLimit: number, askedToday: number): number =>
  Math.max(0, dailyLimit - askedToday);
