import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { insertStamp, updateStamp, type Tx } from '../../platform/database/index.js';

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

  /**
   * The settings of an Institution for a change, the row locked. No row reads as the defaults at version 1: the first
   * change inserts it at version 2, as an update would have left it.
   */
  async lockedSettings(
    tx: Tx,
    institutionId: string,
  ): Promise<AiSettings & { version: number; stored: boolean }> {
    const row = await tx
      .selectFrom('ai_institution_settings')
      .select(['ai_enabled', 'monthly_question_cap', 'version'])
      .where('institution_id', '=', institutionId)
      .forUpdate()
      .executeTakeFirst();
    return row
      ? {
          aiEnabled: row.ai_enabled,
          monthlyQuestionCap: row.monthly_question_cap,
          version: row.version,
          stored: true,
        }
      : { aiEnabled: true, monthlyQuestionCap: null, version: 1, stored: false };
  }

  /** Writes the settings; `false` when two first changes met and the other one inserted the row first. */
  async save(
    tx: Tx,
    institution: { id: string; societyId: string },
    stored: boolean,
    values: AiSettings,
  ): Promise<boolean> {
    if (stored) {
      await tx
        .updateTable('ai_institution_settings')
        .set({
          ai_enabled: values.aiEnabled,
          monthly_question_cap: values.monthlyQuestionCap,
          ...updateStamp(),
        })
        .where('institution_id', '=', institution.id)
        .execute();
      return true;
    }
    const inserted = await tx
      .insertInto('ai_institution_settings')
      .values({
        institution_id: institution.id,
        society_id: institution.societyId,
        ai_enabled: values.aiEnabled,
        monthly_question_cap: values.monthlyQuestionCap,
        version: 2,
        ...insertStamp(),
      })
      .onConflict((conflict) => conflict.column('institution_id').doNothing())
      .returning('institution_id')
      .executeTakeFirst();
    return inserted !== undefined;
  }
}
