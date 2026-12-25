import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AppConfig } from '../../config/app-config.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { DatabaseService } from '../../platform/database/index.js';
import type { AiSettingsRepository } from './ai-settings.repository.js';
import type { AiUsageQueryDto } from './ai-usage.dto.js';
import type { AiUsageRepository, AiUsageRow } from './ai-usage.repository.js';
import { aiUsageResource } from './ai-usage.resource.js';
import { AiUsageService } from './ai-usage.service.js';

type Reader = (...args: never[]) => Promise<unknown>;

const superAdmin = { personId: 'sa-1', roleCode: 1 } as unknown as Principal;
const row: AiUsageRow = {
  institution_id: 'institution-1',
  institution_name: 'Green Valley',
  society_id: 'society-1',
  society_name: 'Green Society',
  ai_enabled: true,
  monthly_question_cap: null,
  effective_cap: 3000,
  questions_today: 2,
  questions_month: 30,
  input_tokens_month: '4000',
  output_tokens_month: '900',
  estimated_cost_inr: '0.2898',
  recent_questions: 200,
  recent_cost_inr: '30.000000',
  version: 1,
};

function build(
  stored = {
    aiEnabled: true,
    monthlyQuestionCap: null as number | null,
    version: 1,
    stored: false,
  },
) {
  const transaction = vi.fn<(tenant: unknown, work: (tx: object) => unknown) => unknown>(
    (_tenant, work) => work({}),
  );
  const page = vi.fn<Reader>().mockResolvedValue([row]);
  const count = vi.fn<Reader>().mockResolvedValue(41);
  const one = vi.fn<Reader>().mockResolvedValue(row);
  const platformUse = vi.fn<Reader>().mockResolvedValue({ questions: 40, costInr: '6.000000' });
  const lockedSettings = vi.fn<Reader>().mockResolvedValue(stored);
  const save = vi.fn<Reader>().mockResolvedValue(true);
  const record = vi.fn<Reader>().mockResolvedValue(undefined);
  const service = new AiUsageService(
    { transaction } as unknown as DatabaseService,
    { page, count, one, platformUse } as unknown as AiUsageRepository,
    { lockedSettings, save } as unknown as AiSettingsRepository,
    { record } as unknown as AuditService,
    { env: { AI_DEFAULT_MONTHLY_QUESTIONS: 3000, AI_PAUSED: true } } as unknown as AppConfig,
    new FixedClock(new Date('2026-12-14T05:00:00Z')),
  );
  return { service, transaction, page, count, one, platformUse, lockedSettings, save, record };
}

const query = (extra: Partial<AiUsageQueryDto> = {}) =>
  ({ page: 2, limit: 20, ...extra }) as AiUsageQueryDto;

describe('aiUsageResource', () => {
  it('turns the row into the page’s shape, with the share of the cap used', () => {
    expect(aiUsageResource(row)).toEqual({
      institutionId: 'institution-1',
      institutionName: 'Green Valley',
      societyId: 'society-1',
      societyName: 'Green Society',
      aiEnabled: true,
      monthlyQuestionCap: null,
      effectiveCap: 3000,
      questionsToday: 2,
      questionsThisMonth: 30,
      inputTokensThisMonth: 4000,
      outputTokensThisMonth: 900,
      estimatedCostInr: '0.2898',
      capUsedPercent: 1,
      costPerQuestionInr: '0.1500',
      costFromOwnUse: true,
      version: 1,
    });
  });
});

describe('AiUsageService.list (PLT-46)', () => {
  it('reads this India month by default, the largest use first, with the platform figures', async () => {
    const { service, page, count, platformUse } = build();
    const res = await service.list(superAdmin, query());
    expect(page).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        from: '2026-12-01',
        to: '2026-12-31',
        today: '2026-12-14',
        averageFrom: '2026-09-16',
        defaultCap: 3000,
      }),
      'questionsThisMonth',
      20,
      20,
    );
    expect(count).toHaveBeenCalledTimes(1);
    expect(res.options.meta).toEqual({
      page: 2,
      limit: 20,
      totalItems: 41,
      totalPages: 3,
      platform: {
        defaultMonthlyQuestionCap: 3000,
        paused: true,
        costPerQuestionInr: '0.2328',
        costFromOwnUse: false,
      },
    });
    expect(platformUse).toHaveBeenCalledWith(expect.anything(), '2026-09-16', '2026-12-14');
    expect(res.data).toHaveLength(1);
  });

  it('passes the month, the search, the Society and the sort on', async () => {
    const { service, page } = build();
    await service.list(
      superAdmin,
      query({ month: '2027-02', q: 'green', societyId: 'society-1', sort: 'capUsedPercent' }),
    );
    expect(page).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        from: '2027-02-01',
        to: '2027-02-28',
        q: 'green',
        societyId: 'society-1',
      }),
      'capUsedPercent',
      20,
      20,
    );
  });
});

describe('AiUsageService.update (PLT-47)', () => {
  it('needs a setting', async () => {
    const { service, transaction } = build();
    await expect(
      service.update(superAdmin, 'institution-1', { version: 1 }),
    ).rejects.toBeInstanceOf(AppException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('is 404 for an Institution that is not listed', async () => {
    const { service, one, save } = build();
    one.mockResolvedValue(undefined);
    await expect(
      service.update(superAdmin, 'institution-1', { version: 1, aiEnabled: false }),
    ).rejects.toMatchObject({ status: 404 });
    expect(save).not.toHaveBeenCalled();
  });

  it('writes the change in a transaction that names the Society and the Institution, and audits it', async () => {
    const { service, transaction, save, record } = build();
    const res = await service.update(superAdmin, 'institution-1', {
      version: 1,
      monthlyQuestionCap: 50,
    });
    expect(transaction).toHaveBeenLastCalledWith(
      expect.objectContaining({ societyId: 'society-1', institutionIds: ['institution-1'] }),
      expect.any(Function),
    );
    expect(save).toHaveBeenCalledWith(
      expect.anything(),
      { id: 'institution-1', societyId: 'society-1' },
      false,
      { aiEnabled: true, monthlyQuestionCap: 50 },
    );
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'ai_settings.update',
        societyId: 'society-1',
        institutionId: 'institution-1',
        before: { ai_enabled: true, monthly_question_cap: null },
        after: { ai_enabled: true, monthly_question_cap: 50 },
      }),
    );
    expect(res.institutionId).toBe('institution-1');
  });

  it('writes and audits nothing when the settings stay as they are', async () => {
    const { service, save, record } = build();
    await service.update(superAdmin, 'institution-1', { version: 1, aiEnabled: true });
    expect(save).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('is 409 for a stale version', async () => {
    const { service, save } = build({
      aiEnabled: true,
      monthlyQuestionCap: 5,
      version: 3,
      stored: true,
    });
    await expect(
      service.update(superAdmin, 'institution-1', { version: 2, monthlyQuestionCap: 6 }),
    ).rejects.toMatchObject({ status: 409, options: { details: { currentVersion: 3 } } });
    expect(save).not.toHaveBeenCalled();
  });

  it('is 409 when the first change of another screen got there first', async () => {
    const { service, save, record } = build();
    save.mockResolvedValue(false);
    await expect(
      service.update(superAdmin, 'institution-1', { version: 1, aiEnabled: false }),
    ).rejects.toMatchObject({ status: 409 });
    expect(record).not.toHaveBeenCalled();
  });
});
