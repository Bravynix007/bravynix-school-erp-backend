import { Injectable } from '@nestjs/common';
import type { Tx } from '../../platform/database/index.js';

/** What Super Admin keeps for an Institution (PRD decision 39); no row means the defaults. */
export interface AiSettings {
  aiEnabled: boolean;
  /** `null`: the platform's default cap. */
  monthlyQuestionCap: number | null;
}

/** Reads the switch and the cap of an Institution, in the caller's transaction. */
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
}
