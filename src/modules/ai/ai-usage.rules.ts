import { AppException } from '../../common/http/app-exception.js';
import { FieldErrorCode } from '../../common/http/error-codes.js';
import { addDays } from '../../common/time/calendar-days.js';
import { fieldError } from '../../common/validation/field-error.js';

/** The first and last India date of a month, `YYYY-MM-DD`, for the sums of `ai_usage_daily`. */
export function monthRange(month: string): { from: string; to: string } {
  const [year, number] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

/** The month of an India date, `YYYY-MM`. */
export function monthOf(date: string): string {
  return date.slice(0, 7);
}

/** The days of recent use a question's average cost is worked out from, today included, so an old price ages out. */
const AVERAGE_DAYS = 90;

export const averageFrom = (today: string): string => addDays(today, 1 - AVERAGE_DAYS);

/** What Super Admin keeps for an Institution; no row means these defaults. */
export interface AiSettingsValues {
  aiEnabled: boolean;
  monthlyQuestionCap: number | null;
}

export interface AiSettingsChange {
  aiEnabled?: boolean;
  monthlyQuestionCap?: number | null;
}

/** A change that names neither setting is 400 `REQUIRED`: there is nothing to change. */
export function requireSetting(change: AiSettingsChange): void {
  if (change.aiEnabled === undefined && change.monthlyQuestionCap === undefined) {
    throw AppException.validation([fieldError('aiEnabled', FieldErrorCode.REQUIRED)]);
  }
}

/** The settings after the change; a setting left out keeps its value. */
export function settingsAfter(
  current: AiSettingsValues,
  change: AiSettingsChange,
): AiSettingsValues {
  return {
    aiEnabled: change.aiEnabled ?? current.aiEnabled,
    monthlyQuestionCap:
      change.monthlyQuestionCap === undefined
        ? current.monthlyQuestionCap
        : change.monthlyQuestionCap,
  };
}

export function sameSettings(a: AiSettingsValues, b: AiSettingsValues): boolean {
  return a.aiEnabled === b.aiEnabled && a.monthlyQuestionCap === b.monthlyQuestionCap;
}
