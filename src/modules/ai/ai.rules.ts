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

const IST_OFFSET_MS = 330 * 60_000;

/** Whole seconds from `now` to the next 00:00 in India (the daily limit starts again), at least 1. */
export function secondsUntilIstMidnight(now: Date): number {
  const ist = now.getTime() + IST_OFFSET_MS;
  const day = 86_400_000;
  return Math.max(1, Math.ceil((day - (ist % day)) / 1000));
}

/** Whole seconds from `now` to 00:00 India time on the 1st of the next month (the monthly cap starts again), at least 1. */
export function secondsUntilIstNextMonth(now: Date): number {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const next = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + 1, 1);
  return Math.max(1, Math.ceil((next - ist.getTime()) / 1000));
}

/** The first day (`YYYY-MM-01`) of the month of a `YYYY-MM-DD` date. */
export const monthStartOf = (date: string): string => `${date.slice(0, 7)}-01`;

/**
 * What a call cost, in rupees, as an estimate for the Super Admin's usage page: Gemini 2.5 Flash at about 0.30 and
 * 2.50 US dollars a million tokens in and out, at 84 rupees a dollar (Assumed; not a bill).
 */
export function estimateCostInr(inputTokens: number, outputTokens: number): number {
  const inr = (inputTokens * 25.2 + outputTokens * 210) / 1_000_000;
  return Math.round(inr * 1_000_000) / 1_000_000;
}

/** The cap levels a month's questions have reached, 80 and 100 (percent), for the notices (API design 10.28a). */
export const CAP_NOTICE_LEVELS = [80, 100] as const;

/**
 * The levels reached once `answered` questions are counted against a cap. A cap of 0 reaches none: the assistant is
 * off for the school, which is no news to tell them.
 */
export function capLevelsReached(answered: number, cap: number): number[] {
  if (cap <= 0) return [];
  return CAP_NOTICE_LEVELS.filter((level) => answered * 100 >= cap * level);
}

/** How much of the cap is used, in percent with one decimal; a cap of 0 is used up. */
export function capUsedPercent(answered: number, cap: number): number {
  if (cap <= 0) return 100;
  return Math.round((answered * 1000) / cap) / 10;
}
