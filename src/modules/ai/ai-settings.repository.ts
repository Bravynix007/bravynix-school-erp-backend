import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Tx } from '../../platform/database/index.js';

/** What Super Admin keeps for an Institution (PRD decision 39); no row means the defaults. */
export interface AiSettings {
  aiEnabled: boolean;
  /** `null`: the platform's default cap. */
  monthlyQuestionCap: number | null;
}

/** Reads the switch, the cap and the month's usage of an Institution, in the caller's transaction. */
@Injectable()
export class AiSettingsRepository {
  async settingsOf(tx: Tx, institutionId: string): Promise<AiSettings | undefined> {
    const row = await tx
      .selectFrom('ai_institution_settings')
      .select(['ai_enabled', 'monthly_question_cap'])
      .where('institution_id', '=', institutionId)
      .executeTakeFirst();
    return row && { aiEnabled: row.ai_enabled, monthlyQuestionCap: row.monthly_question_cap };
  }

  /** The questions answered for an Institution from `from` to `to` (`YYYY-MM-DD`, both included). */
  async questionsBetween(tx: Tx, institutionId: string, from: string, to: string): Promise<number> {
    const { rows } = await sql<{ total: string | null }>`
      select sum(question_count)::text as total from ai_usage_daily
      where institution_id = ${institutionId} and usage_date between ${from}::date and ${to}::date
    `.execute(tx);
    return Number(rows[0]?.total ?? 0);
  }
}
