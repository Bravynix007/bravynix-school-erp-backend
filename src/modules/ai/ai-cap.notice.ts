import type { Notice } from '../../platform/notifications/index.js';

/** The category of notices about the assistant (DDD 9.8): the same as the reports, which say what they are about. */
const AI_CATEGORY = 9;
/** The tab of a notice for one person: "Only for you". */
const ONLY_FOR_YOU = 1;

export interface CapNews {
  societyId: string;
  institutionId: string;
  institutionName: string;
  /** The first day of the month, `YYYY-MM-01`. */
  month: string;
  /** 80 or 100, in percent of the cap. */
  level: number;
  at: Date;
}

/**
 * Tells the Owners and Admins that their school's questions to the assistant reached 80% or all of this month's cap
 * (API design 10.28a). No target: there is no screen to open. The text names the school and the level and no numbers of
 * use, which the Super Admin keeps.
 */
export function capNotice(news: CapNews, adminIds: readonly string[]): Notice {
  const reached = news.level >= 100;
  return {
    societyId: news.societyId,
    institutionId: news.institutionId,
    sourceKey: `ai-cap:${news.institutionId}:${news.month}:${news.level.toString()}`,
    occurredAt: news.at,
    category: AI_CATEGORY,
    tab: ONLY_FOR_YOU,
    title: reached ? 'Assistant limit reached' : 'Assistant use at 80% of the limit',
    body: reached
      ? `Parents at ${news.institutionName} cannot ask the assistant more questions until next month. Ask BravyNix if the limit should be raised.`
      : `Questions to the assistant at ${news.institutionName} have reached 80% of this month's limit.`,
    senderDisplayName: 'BravyNix',
    target: null,
    receivers: adminIds.map((userId) => ({ userId })),
  };
}
