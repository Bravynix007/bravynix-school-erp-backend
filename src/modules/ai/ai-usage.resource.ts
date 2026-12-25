import type { PageMeta } from '../../common/http/api-result.js';
import type { AiUsageRow } from './ai-usage.repository.js';
import { capUsedPercent, questionCost, type QuestionCost } from './ai.rules.js';

/** PLT-46 and the answer of PLT-47 (API design 10.28a): one Institution's AI use of a month, with its cap. */
export interface AiUsageResource extends QuestionCost {
  institutionId: string;
  institutionName: string;
  societyId: string;
  societyName: string;
  aiEnabled: boolean;
  /** `null`: the platform default. */
  monthlyQuestionCap: number | null;
  effectiveCap: number;
  questionsToday: number;
  questionsThisMonth: number;
  inputTokensThisMonth: number;
  outputTokensThisMonth: number;
  /** Rupees with four decimals; an estimate, not a bill. */
  estimatedCostInr: string;
  capUsedPercent: number;
  version: number;
}

/** What the page says about the whole platform beside its rows. */
export interface AiUsageMeta extends PageMeta {
  platform: QuestionCost & { defaultMonthlyQuestionCap: number; paused: boolean };
}

export function aiUsageResource(row: AiUsageRow): AiUsageResource {
  return {
    institutionId: row.institution_id,
    institutionName: row.institution_name,
    societyId: row.society_id,
    societyName: row.society_name,
    aiEnabled: row.ai_enabled,
    monthlyQuestionCap: row.monthly_question_cap,
    effectiveCap: row.effective_cap,
    questionsToday: row.questions_today,
    questionsThisMonth: row.questions_month,
    inputTokensThisMonth: Number(row.input_tokens_month),
    outputTokensThisMonth: Number(row.output_tokens_month),
    estimatedCostInr: row.estimated_cost_inr,
    capUsedPercent: capUsedPercent(row.questions_month, row.effective_cap),
    ...questionCost(row.recent_questions, Number(row.recent_cost_inr)),
    version: row.version,
  };
}
