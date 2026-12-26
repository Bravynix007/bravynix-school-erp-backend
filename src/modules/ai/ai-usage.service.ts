import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { requireVersion } from '../../common/http/require-version.js';
import { pageMeta, pageOffset } from '../../common/pagination/pagination.js';
import { Clock } from '../../common/time/clock.js';
import { AppConfig } from '../../config/app-config.js';
import { AuditService, type AuditValues } from '../../platform/audit/index.js';
import { DatabaseService, platformTenant, type Tx } from '../../platform/database/index.js';
import type { AiUsageQueryDto, UpdateAiSettingsDto } from './ai-usage.dto.js';
import { AiUsageRepository, type AiUsageFilter } from './ai-usage.repository.js';
import { aiUsageResource, type AiUsageMeta, type AiUsageResource } from './ai-usage.resource.js';
import {
  averageFrom,
  monthOf,
  monthRange,
  requireSetting,
  sameSettings,
  settingsAfter,
  type AiSettingsValues,
} from './ai-usage.rules.js';
import { AiSettingsRepository } from './ai-settings.repository.js';
import { questionCost } from './ai.rules.js';

const auditView = (values: AiSettingsValues): AuditValues => ({
  ai_enabled: values.aiEnabled,
  monthly_question_cap: values.monthlyQuestionCap,
});

/**
 * PLT-46 and PLT-47 (API design 10.28a; PRD 7.15): what each school uses of the assistant this month, and the switch
 * and the monthly cap Super Admin keeps for it. The page reads counts and tokens only, never chat text.
 */
@Injectable()
export class AiUsageService {
  constructor(
    private readonly database: DatabaseService,
    private readonly usage: AiUsageRepository,
    private readonly settings: AiSettingsRepository,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  /** PLT-46: the active Institutions, the largest use of the month first. */
  async list(principal: Principal, query: AiUsageQueryDto): Promise<ApiResult<AiUsageResource[]>> {
    const today = this.clock.todayIst();
    const filter = this.filter(monthRange(query.month ?? monthOf(today)), today);
    filter.q = query.q;
    filter.societyId = query.societyId;
    const { rows, total, use } = await this.database.transaction(
      platformTenant(principal),
      async (tx) => ({
        rows: await this.usage.page(
          tx,
          filter,
          query.sort ?? 'questionsThisMonth',
          pageOffset(query.page, query.limit),
          query.limit,
        ),
        total: await this.usage.count(tx, filter),
        use: await this.usage.platformUse(tx, filter.averageFrom, today),
      }),
    );
    const meta: AiUsageMeta = {
      ...pageMeta(query.page, query.limit, total),
      platform: { ...this.platform(), ...questionCost(use.questions, Number(use.costInr)) },
    };
    return ApiResult.list(rows.map(aiUsageResource), meta);
  }

  /**
   * PLT-47: the switch and the cap of one Institution; 404 for an unknown or deactivated one, 409 `VERSION_CONFLICT`
   * for a stale screen. A change that leaves both as they are writes nothing. The answer is the Institution's row of
   * PLT-46 for this month. An Institution with no settings yet reads at version 1, and the first change makes it 2.
   */
  async update(
    principal: Principal,
    institutionId: string,
    body: UpdateAiSettingsDto,
  ): Promise<AiUsageResource> {
    requireSetting(body);
    const today = this.clock.todayIst();
    const filter = {
      ...this.filter(monthRange(monthOf(today)), today),
      institutionId,
    };
    // The Society is only known once the Institution is read; the write then names both, as the audit policy needs.
    const known = await this.database.transaction(platformTenant(principal), (tx) =>
      this.row(tx, filter),
    );
    const tenant = platformTenant(principal, known.society_id, [institutionId]);
    const row = await this.database.transaction(tenant, async (tx) => {
      const current = await this.settings.lockedSettings(tx, institutionId);
      requireVersion(current, body.version);
      const before: AiSettingsValues = {
        aiEnabled: current.aiEnabled,
        monthlyQuestionCap: current.monthlyQuestionCap,
      };
      const after = settingsAfter(before, body);
      if (!sameSettings(before, after)) {
        const saved = await this.settings.save(
          tx,
          { id: institutionId, societyId: known.society_id },
          current.stored,
          after,
        );
        // Two first changes met: the other one made the row, so this screen is stale.
        if (!saved) throw AppException.versionConflict(2);
        await this.audit.record(tx, {
          action: 'ai_settings.update',
          societyId: known.society_id,
          institutionId,
          entityType: 'ai_institution_settings',
          entityId: institutionId,
          before: auditView(before),
          after: auditView(after),
        });
      }
      return this.row(tx, filter);
    });
    return aiUsageResource(row);
  }

  private async row(tx: Tx, filter: AiUsageFilter) {
    const row = await this.usage.one(tx, filter);
    if (!row) throw AppException.notFound();
    return row;
  }

  private filter(range: { from: string; to: string }, today: string): AiUsageFilter {
    return {
      ...range,
      today,
      averageFrom: averageFrom(today),
      defaultCap: this.config.env.AI_DEFAULT_MONTHLY_QUESTIONS,
    };
  }

  private platform() {
    const { env } = this.config;
    return { defaultMonthlyQuestionCap: env.AI_DEFAULT_MONTHLY_QUESTIONS, paused: env.AI_PAUSED };
  }
}
