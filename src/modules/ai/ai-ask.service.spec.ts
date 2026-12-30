import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import type { Clock } from '../../common/time/clock.js';
import type { AppConfig } from '../../config/app-config.js';
import type { DatabaseService } from '../../platform/database/index.js';
import type { GrantDirectory } from '../../platform/identity/index.js';
import type { Notifications } from '../../platform/notifications/index.js';
import type { ChildContexts, InstitutionDirectory } from '../../platform/tenancy/index.js';
import type { AiChatRepository } from './ai-chat.repository.js';
import { AiAskService, AiCancelled, type PreparedQuestion } from './ai-ask.service.js';
import type { AiSettingsRepository } from './ai-settings.repository.js';
import { AiBlocked } from './ai-model.js';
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
  const claimCapNotice = vi.fn<Reader>().mockResolvedValue(true);
  const notify = vi.fn<Reader>().mockResolvedValue('job');
  const reserve = vi.fn<Reader>().mockResolvedValue({ refused: null, askedToday: 0 });
  const release = vi.fn<Reader>().mockResolvedValue(undefined);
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
    {
      reserve,
      release,
      messagesOn,
      insertPair,
      recordCall,
      claimCapNotice,
    } as unknown as AiChatRepository,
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
    {
      adminIdsOf: vi.fn<Reader>().mockResolvedValue(['owner-1', 'admin-1']),
    } as unknown as GrantDirectory,
    {
      names: vi
        .fn<Reader>()
        .mockResolvedValue(new Map([['institution-1', { name: 'Green Valley' }]])),
    } as unknown as InstitutionDirectory,
    { notify } as unknown as Notifications,
  );
  return {
    service,
    model,
    transaction,
    settingsOf,
    questionsBetween,
    claimCapNotice,
    notify,
    reserve,
    release,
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
  it('prepares a question: the prompt, the child’s facts, a place held and the limit', async () => {
    const { service, reserve, transaction } = build();
    reserve.mockResolvedValue({ refused: null, askedToday: 3 });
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
    expect(reserve).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: prepared.reservationId,
        studentId: 'child-1',
        chatDate: '2026-11-17',
        monthStart: '2026-11-01',
        dailyLimit: 20,
        monthlyCap: 3000,
        // The time limit and a margin, so a place nobody gave back expires soon after the answer could have ended.
        ttlSeconds: 55,
      }),
    );
    // The school's settings are read in a tenant that has the child's Society and Institution.
    expect(transaction).toHaveBeenCalledWith(
      expect.objectContaining({ societyId: 'society-1', institutionIds: ['institution-1'] }),
      expect.any(Function),
    );
  });

  it('refuses while the platform pauses the assistant, before reading anything', async () => {
    const { service, settingsOf, reserve } = build({ AI_PAUSED: true });
    const error = await refusal(service.prepare(parent, 'child-1', 'Hi'));
    expect([error.status, error.code]).toEqual([503, 'AI_PAUSED']);
    expect(settingsOf).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
  });

  it('refuses a school that Super Admin switched off, without holding a place', async () => {
    const { service, settingsOf, reserve } = build();
    settingsOf.mockResolvedValue({ aiEnabled: false, monthlyQuestionCap: null });
    const error = await refusal(service.prepare(parent, 'child-1', 'Hi'));
    expect([error.status, error.code]).toEqual([403, 'AI_DISABLED']);
    expect(reserve).not.toHaveBeenCalled();
  });

  it('refuses at the child’s daily limit, with the seconds to midnight', async () => {
    const { service, reserve } = build({ AI_DAILY_QUESTION_LIMIT: 2 });
    reserve.mockResolvedValue({ refused: 'daily', askedToday: 2 });
    const error = await refusal(service.prepare(parent, 'child-1', 'Hi'));
    expect([error.status, error.code]).toEqual([429, 'AI_DAILY_LIMIT']);
    expect(error.options.retryAfterSeconds).toBe(13.5 * 3600);
  });

  it('refuses at the school’s monthly cap, with the seconds to the 1st', async () => {
    const { service, reserve } = build();
    reserve.mockResolvedValue({ refused: 'monthly', askedToday: 0 });
    const error = await refusal(service.prepare(parent, 'child-1', 'Hi'));
    expect([error.status, error.code]).toEqual([429, 'AI_MONTHLY_LIMIT']);
    expect(error.options.retryAfterSeconds).toBe(13 * 86_400 + 13.5 * 3600);
  });

  it('asks for the school’s own cap, and the platform’s default without one', async () => {
    const { service, settingsOf, reserve } = build();
    settingsOf.mockResolvedValue({ aiEnabled: true, monthlyQuestionCap: 100 });
    await service.prepare(parent, 'child-1', 'Hi');
    expect(reserve).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ monthlyCap: 100 }),
    );
    settingsOf.mockResolvedValue({ aiEnabled: true, monthlyQuestionCap: 0 });
    await service.prepare(parent, 'child-1', 'Hi');
    expect(reserve).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ monthlyCap: 0 }),
    );
    settingsOf.mockResolvedValue(undefined);
    await service.prepare(parent, 'child-1', 'Hi');
    expect(reserve).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ monthlyCap: 3000 }),
    );
  });

  it('gives the place back when the child’s facts cannot be read', async () => {
    const { service, factsOf, release, reserve } = build();
    factsOf.mockRejectedValue(new Error('database down'));
    await expect(service.prepare(parent, 'child-1', 'Hi')).rejects.toThrow('database down');
    const id = (reserve.mock.calls[0] as unknown as [unknown, { id: string }])[1].id;
    expect(release).toHaveBeenCalledWith(expect.anything(), id);
  });
});

const noop = (): void => undefined;

const prepared = (service: AiAskService): Promise<PreparedQuestion> =>
  service.prepare(parent, 'child-1', 'How is my attendance?');

describe('AiAskService.answer', () => {
  it('streams the answer word by word, stores both messages and logs one answered call', async () => {
    const { service, model, insertPair, recordCall, reserve, release } = build();
    reserve.mockResolvedValue({ refused: null, askedToday: 4 });
    model.answerNext('Your attendance is 92 percent this month.');
    const pieces: string[] = [];
    const done = await service.answer(
      await prepared(service),
      new AbortController().signal,
      (text) => pieces.push(text),
      noop,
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
    // The place held for the question is given back in the same transaction that stores the answer.
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('sends a learning answer part by part and stores the parts beside its plain words', async () => {
    const { service, model, insertPair } = build();
    model.answerNext('@example\nA roti in two.\n@turn\nWhat is one piece called?');
    const sent: unknown[] = [];
    const done = await service.answer(
      await prepared(service),
      new AbortController().signal,
      (text) => sent.push(text),
      (part) => sent.push(part),
    );
    const parts = [
      { type: 'example', text: 'A roti in two.' },
      { type: 'turn', text: 'What is one piece called?' },
    ];
    expect(sent).toEqual([parts[0], 'A roti in two.', parts[1], '\n\nWhat is one piece called?']);
    expect(done.answer.parts).toEqual(parts);
    expect(done.answer.content).toBe('A roti in two.\n\nWhat is one piece called?');
    const [, rows] = insertPair.mock.calls[0] as unknown as [unknown, { parts?: string }[]];
    expect(rows.map((row) => row.parts)).toEqual([undefined, JSON.stringify(parts)]);
  });

  it('tells where to turn when the provider blocks before anything has reached the phone', async () => {
    const { service, model, insertPair, recordCall } = build();
    // The model had begun a part, which was still being collected.
    vi.spyOn(model, 'stream').mockImplementation(async (_request, onText) => {
      onText('@example\nA sto');
      throw new AiBlocked('Call 14416 now.', 90, 3);
    });
    const sent: unknown[] = [];
    const done = await service.answer(
      await prepared(service),
      new AbortController().signal,
      (text) => sent.push(text),
      (part) => sent.push(part),
    );
    expect(sent.join('')).toBe('Call 14416 now.');
    expect(done.answer).toMatchObject({ content: 'Call 14416 now.', parts: null });
    expect(insertPair).toHaveBeenCalledTimes(1);
    expect(recordCall).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ outcome: 1, inputTokens: 90, outputTokens: 3 }),
    );
  });

  it('fails, and adds no helplines, when the provider blocks an answer part way', async () => {
    const { service, model, insertPair } = build();
    vi.spyOn(model, 'stream').mockImplementation(async (_request, onText) => {
      onText('Half an answer ');
      throw new AiBlocked('Call 14416 now.', 90, 3);
    });
    const sent: string[] = [];
    const error = await refusal(
      service.answer(
        await prepared(service),
        new AbortController().signal,
        (text) => sent.push(text),
        noop,
      ),
    );
    expect(error.code).toBe('AI_UNAVAILABLE');
    expect(sent).toEqual(['Half an answer ']);
    expect(insertPair).not.toHaveBeenCalled();
  });

  it('leaves out a picture the model’s token limit cut off', async () => {
    const { service, model } = build();
    vi.spyOn(model, 'stream').mockImplementation(async (_request, onText) => {
      const text = '@example\nA line.\n@picture number_line\nfrom: 0\nto: 10\nstep: 1';
      onText(text);
      return { text, inputTokens: 1, outputTokens: 2048, cut: true };
    });
    const done = await answerOne({ service } as ReturnType<typeof build>);
    expect(done.answer.parts).toEqual([{ type: 'example', text: 'A line.' }]);
  });

  it('turns a provider failure into AI_UNAVAILABLE: logged as failed, nothing stored', async () => {
    const { service, model, insertPair, recordCall, release } = build();
    model.failNext();
    const error = await refusal(
      service.answer(await prepared(service), new AbortController().signal, noop, noop),
    );
    expect([error.status, error.code]).toEqual([503, 'AI_UNAVAILABLE']);
    expect(insertPair).not.toHaveBeenCalled();
    expect(recordCall).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ outcome: 2 }),
    );
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('treats an empty answer as a failure', async () => {
    const { service, model, insertPair } = build();
    model.answerNext('   ');
    const error = await refusal(
      service.answer(await prepared(service), new AbortController().signal, noop, noop),
    );
    expect(error.code).toBe('AI_UNAVAILABLE');
    expect(insertPair).not.toHaveBeenCalled();
  });

  it('logs a cancelled call when the phone goes away, and stores nothing', async () => {
    const { service, model, insertPair, recordCall } = build();
    model.holdNext();
    const controller = new AbortController();
    const running = service.answer(await prepared(service), controller.signal, noop, noop);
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
      service.answer(await prepared(service), new AbortController().signal, noop, noop),
    );
    expect(error.code).toBe('AI_UNAVAILABLE');
  });

  it('still reports the answer’s own error when the failed call cannot be logged', async () => {
    const { service, model, recordCall, release } = build();
    model.failNext();
    recordCall.mockRejectedValue(new Error('database down'));
    expect(
      (
        await refusal(
          service.answer(await prepared(service), new AbortController().signal, noop, noop),
        )
      ).code,
    ).toBe('AI_UNAVAILABLE');
    // The place is still given back, alone.
    expect(release).toHaveBeenCalledTimes(1);
  });
});

const answerOne = async (build_: ReturnType<typeof build>) =>
  build_.service.answer(await prepared(build_.service), new AbortController().signal, noop, noop);

describe('AiAskService.answer: the notices of the school’s cap', () => {
  it('says nothing below 80% of the cap', async () => {
    const built = build();
    built.questionsBetween.mockResolvedValue(2399);
    await answerOne(built);
    expect(built.claimCapNotice).not.toHaveBeenCalled();
    expect(built.notify).not.toHaveBeenCalled();
  });

  it('tells the Owners and Admins at 80%, once', async () => {
    const built = build();
    built.questionsBetween.mockResolvedValue(2400);
    await answerOne(built);
    expect(built.claimCapNotice).toHaveBeenCalledTimes(1);
    expect(built.claimCapNotice).toHaveBeenCalledWith(
      expect.anything(),
      'child-1',
      '2026-11-01',
      80,
    );
    expect(built.notify).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        category: 9,
        target: null,
        sourceKey: 'ai-cap:institution-1:2026-11-01:80',
        receivers: [{ userId: 'owner-1' }, { userId: 'admin-1' }],
      }),
      'parent-1',
    );
  });

  it('tells them again at 100%, and both when one answer crosses both lines', async () => {
    const built = build();
    built.settingsOf.mockResolvedValue({ aiEnabled: true, monthlyQuestionCap: 10 });
    built.questionsBetween.mockResolvedValue(10);
    await answerOne(built);
    expect(
      built.claimCapNotice.mock.calls.map((call) => (call as unknown as unknown[])[3]),
    ).toEqual([80, 100]);
    expect(built.notify).toHaveBeenCalledTimes(2);
  });

  it('sends nothing for a line another answer already claimed', async () => {
    const built = build();
    built.questionsBetween.mockResolvedValue(2500);
    built.claimCapNotice.mockResolvedValue(false);
    await answerOne(built);
    expect(built.notify).not.toHaveBeenCalled();
  });

  it('keeps the answer when the notice cannot be sent', async () => {
    const built = build();
    built.questionsBetween.mockResolvedValue(3000);
    built.claimCapNotice.mockRejectedValue(new Error('database down'));
    await expect(answerOne(built)).resolves.toMatchObject({ answer: expect.anything() });
  });

  it('says nothing for a school whose cap is 0', async () => {
    const built = build();
    built.settingsOf.mockResolvedValue({ aiEnabled: true, monthlyQuestionCap: 0 });
    built.questionsBetween.mockResolvedValue(0);
    await answerOne(built);
    expect(built.claimCapNotice).not.toHaveBeenCalled();
  });
});
