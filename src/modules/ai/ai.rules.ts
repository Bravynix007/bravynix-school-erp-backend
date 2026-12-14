/** Who asked, and who answered (`ai_chat_messages.sender`, DDD 9.11). */
export const AiSender = { user: 1, assistant: 2 } as const;

/** Why an answer was reported (`ai_reports.reason`, PRD 7.15). */
export const AiReportReason = { wrongAnswer: 1, unsafe: 2, other: 3 } as const;

/** Where a report stands (`ai_reports.report_status`); only Super Admin moves it (PRD decision 22). */
export const AiReportStatus = { new: 1, inReview: 2, resolved: 3 } as const;

/** How a call to the model ended (`ai_usage_events.call_outcome`). */
export const AiCallOutcome = { answered: 1, failed: 2, cancelled: 3 } as const;

/** The India date (`YYYY-MM-DD`) of an instant: a chat lasts until 00:00 there (PRD decision 23). */
export function indiaDate(instant: Date): string {
  // India has no daylight saving: a fixed +05:30 offset.
  const shifted = new Date(instant.getTime() + 5.5 * 3_600_000);
  return shifted.toISOString().slice(0, 10);
}
