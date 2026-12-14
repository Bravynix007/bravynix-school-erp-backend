import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import type { Clock } from '../../common/time/clock.js';
import type { AppConfig } from '../../config/app-config.js';
import type { DatabaseService } from '../../platform/database/index.js';
import type { ChildContexts } from '../../platform/tenancy/index.js';
import type { AiChatRepository } from './ai-chat.repository.js';
import { AiAskService, AiCancelled, type PreparedQuestion } from './ai-ask.service.js';
import type { AiSettingsRepository } from './ai-settings.repository.js';
import { FakeAiModel } from './fake-ai-model.js';
import type { ChildSummaryService } from './child-summary.service.js';

type Reader = (...args: never[]) => Promise<unknown>;

const parent = { personId: 'parent-1', roleCode: 5 } as Principal;
const NOW = new Date('2026-11-17T05:00:00Z');

function build(env: Record<string, unknown> = {}) {
  const context = {
    tenant: { personId: 'parent-1', roleCode: 5, childIds: ['child-1'] },
    societyId: 'society-1',
    institutionId: 'institution-1',
  };
  const of = vi.fn<Reader>().mockResolvedValue(context);
  const transaction = vi.fn<(tenant: unknown, work: (tx: object) => unknown) => unknown>(
    (_tenant, work) => work({}),
  );
  const settingsOf = vi.fn<Reader>().mockResolvedValue(undefined);
  const questionsBetween = vi.fn<Reader>().mockResolvedValue(0);
  const questionsOn = vi.fn<Reader>().mockResolvedValue(0);
  const messagesOn = vi.fn<Reader>().mockResolvedValue([]);
  const insertPair = vi.fn<Reader>().mockResolvedValue(undefined);
  const recordCall = vi.fn<Reader>().mockResolvedValue(undefined);
  const factsOf = vi.fn<Reader>().mockResolvedValue({
    today: '2026-11-17',
    attendance: null,
    results: null,
    upcomingExams: null,
    homework: null,
    fees: null,
    timetable: null,
    events: null,
    stars: null,
  });
  const model = new FakeAiModel();
  const service = new AiAskService(
    { transaction } as unknown as DatabaseService,
    { of } as unknown as ChildContexts,
    { questionsOn, messagesOn, insertPair, recordCall } as unknown as AiChatRepository,
    { settingsOf, questionsBetween } as unknown as AiSettingsRepository,
    { factsOf } as unknown as ChildSummaryService,
    model,
    {
      env: {
        AI_PAUSED: false,
        AI_DAILY_QUESTION_LIMIT: 20,
        AI_DEFAULT_MONTHLY_QUESTIONS: 3000,
        AI_TIMEOUT_MS: 25_000,
        ...env,
      },
    } as unknown as AppConfig,
    { now: () => NOW, todayIst: () => '2026-11-17' } as unknown as Clock,
  );
  return {
    service,
    model,
    transaction,
    settingsOf,
    questionsBetween,
    questionsOn,
    insertPair,
    recordCall,
    factsOf,
  };
}

const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppException);
  return error as AppException;
};

describe('AiAskService.prepare', () => {
  it('prepares a question: the prompt, the child’s facts, and the limit', async () => {
    const { service, questionsOn, transaction } = build();
    questionsOn.mockResolvedValue(3);
    const prepared = await service.prepare(parent, 'child-1', 'How is my attendance?');
    expect(prepared).toMatchObject({
      studentId: 'child-1',
      personId: 'parent-1',
      societyId: 'society-1',
      institutionId: 'institution-1',
      today: '2026-11-17',
      askedBefore: 3,
      dailyLimit: 20,
    });
    expect(prepared.system).toContain('Summary of the student');
    expect(prepared.questionId).not.toBe(prepared.answerId);
    // The school's settings are read in a tenant that has the child's Society and Institution.
    expect(transaction).toHaveBeenCalledWith(
      expect.objectContaining({ societyId: 'society-1', institutionIds: ['institution-1'] }),
      expect.any(Function),
    );
  });

  it('refuses while the platform pauses the assistant, before reading anything', async () => {
    const { service, settingsOf } = build({ AI_PAUSED: true });
    const error = await refusal(service.prepare(parent, 'child-1', 'Hi'));
    expect([error.status, error.code]).toEqual([503, 'AI_PAUSED']);
    expect(settingsOf).not.toHaveBeenCalled();
  });

  it('refuses a school that Super Admin switched off', async () => {
    const { service, settingsOf } = build();
    settingsOf.mockResolvedValue({ aiEnabled: false, monthlyQuestionCap: null });
    const error = await refusal(service.prepare(parent, 'child-1', 'Hi'));
    expect([error.status, error.code]).toEqual([403, 'AI_DISABLED']);
  });

  it('refuses at the child’s daily limit, with the seconds to midnight', async () => {
    const { service, questionsOn } = build({ AI_DAILY_QUESTION_LIMIT: 2 });
    questionsOn.mockResolvedValue(2);
    const error = await refusal(service.prepare(parent, 'child-1', 'Hi'));
    expect([error.status, error.code]).toEqual([429, 'AI_DAILY_LIMIT']);
    expect(error.options.retryAfterSeconds).toBe(13.5 * 3600);
  });

  it('refuses at the school’s monthly cap: its own cap first, the platform’s default without one', async () => {
    const { service, settingsOf, questionsBetween } = build();
    settingsOf.mockResolvedValue({ aiEnabled: true, monthlyQuestionCap: 100 });
    questionsBetween.mockResolvedValue(100);
    const own = await refusal(service.prepare(parent, 'child-1', 'Hi'));
    expect([own.status, own.code]).toEqual([429, 'AI_MONTHLY_LIMIT']);
    expect(own.options.retryAfterSeconds).toBe(13 * 86_400 + 13.5 * 3600);
    settingsOf.mockResolvedValue(undefined);
    questionsBetween.mockResolvedValue(2999);
    await expect(service.prepare(parent, 'child-1', 'Hi')).resolves.toBeDefined();
    questionsBetween.mockResolvedValue(3000);
    expect((await refusal(service.prepare(parent, 'child-1', 'Hi'))).code).toBe('AI_MONTHLY_LIMIT');
  });

  it('lets a cap of 0 stop every question', async () => {
    const { service, settingsOf } = build();
    settingsOf.mockResolvedValue({ aiEnabled: true, monthlyQuestionCap: 0 });
    expect((await refusal(service.prepare(parent, 'child-1', 'Hi'))).code).toBe('AI_MONTHLY_LIMIT');
  });

  it('reads the month’s usage from its 1st to today', async () => {
    const { service, questionsBetween } = build();
    await service.prepare(parent, 'child-1', 'Hi');
    expect(questionsBetween).toHaveBeenCalledWith(
      expect.anything(),
      'institution-1',
      '2026-11-01',
      '2026-11-17',
    );
  });
});

const prepared = (service: AiAskService): Promise<PreparedQuestion> =>
  service.prepare(parent, 'child-1', 'How is my attendance?');

describe('AiAskService.answer', () => {
  it('streams the answer word by word, stores both messages and logs one answered call', async () => {
    const { service, model, insertPair, recordCall, questionsOn } = build();
    questionsOn.mockResolvedValue(4);
    model.answerNext('Your attendance is 92 percent this month.');
    const pieces: string[] = [];
    const done = await service.answer(
      await prepared(service),
      new AbortController().signal,
      (text) => pieces.push(text),
    );
    expect(pieces.slice(0, -1).every((piece) => piece.endsWith(' '))).toBe(true);
    expect(pieces.join('')).toBe('Your attendance is 92 percent this month.');
    expect(done.answer.content).toBe(pieces.join(''));
    expect(done.question.content).toBe('How is my attendance?');
    expect(done.remainingToday).toBe(15);
    expect(new Date(done.answer.createdAt).getTime()).toBeGreaterThan(
      new Date(done.question.createdAt).getTime(),
    );
    const rows = insertPair.mock.calls[0] as unknown as [unknown, { sender: number }[]];
    expect(rows[1].map((row) => row.sender)).toEqual([1, 2]);
    expect(recordCall).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ outcome: 1, model: 'fake-model', studentId: 'child-1' }),
    );
  });

  it('turns a provider failure into AI_UNAVAILABLE: logged as failed, nothing stored', async () => {
    const { service, model, insertPair, recordCall } = build();
    model.failNext();
    const error = await refusal(
      service.answer(await prepared(service), new AbortController().signal, () => undefined),
    );
    expect([error.status, error.code]).toEqual([503, 'AI_UNAVAILABLE']);
    expect(insertPair).not.toHaveBeenCalled();
    expect(recordCall).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ outcome: 2 }),
    );
  });

  it('treats an empty answer as a failure', async () => {
    const { service, model, insertPair } = build();
    model.answerNext('   ');
    const error = await refusal(
      service.answer(await prepared(service), new AbortController().signal, () => undefined),
    );
    expect(error.code).toBe('AI_UNAVAILABLE');
    expect(insertPair).not.toHaveBeenCalled();
  });

  it('logs a cancelled call when the phone goes away, and stores nothing', async () => {
    const { service, model, insertPair, recordCall } = build();
    model.holdNext();
    const controller = new AbortController();
    const running = service.answer(await prepared(service), controller.signal, () => undefined);
    controller.abort();
    await expect(running).rejects.toBeInstanceOf(AiCancelled);
    expect(insertPair).not.toHaveBeenCalled();
    expect(recordCall).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ outcome: 3 }),
    );
  });

  it('gives up after the time limit with AI_UNAVAILABLE', async () => {
    const { service, model } = build({ AI_TIMEOUT_MS: 20 });
    model.holdNext();
    const error = await refusal(
      service.answer(await prepared(service), new AbortController().signal, () => undefined),
    );
    expect(error.code).toBe('AI_UNAVAILABLE');
  });

  it('still reports the answer’s own error when the failed call cannot be logged', async () => {
    const { service, model, recordCall } = build();
    model.failNext();
    recordCall.mockRejectedValue(new Error('database down'));
    expect(
      (
        await refusal(
          service.answer(await prepared(service), new AbortController().signal, () => undefined),
        )
      ).code,
    ).toBe('AI_UNAVAILABLE');
  });
});
