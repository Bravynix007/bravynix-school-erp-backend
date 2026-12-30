import { BLOCKED_ANSWER, blockedAnswerFor } from './ai-prompt.js';
import { GenerationBlockedError } from 'genkit';
import { AiBlocked } from './ai-model.js';
import { GenkitGeminiModel } from './genkit-gemini-model.js';

const mocks = vi.hoisted(() => ({
  generateStream: vi.fn<(options: Record<string, unknown>) => unknown>(),
  genkit: vi.fn<(options: Record<string, unknown>) => unknown>(),
  googleAI: Object.assign(
    vi.fn<(options: Record<string, unknown>) => unknown>(() => 'plugin'),
    { model: vi.fn<(name: string) => unknown>((name) => `model:${name}`) },
  ),
}));

vi.mock('@genkit-ai/google-genai', () => ({ googleAI: mocks.googleAI }));
vi.mock('genkit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('genkit')>()),
  genkit: (options: Record<string, unknown>) => {
    mocks.genkit(options);
    return { generateStream: mocks.generateStream };
  },
}));

/** What the library throws, as it throws it, when the provider blocks for safety. */
// eslint-disable-next-line @typescript-eslint/require-await
async function rejected(error: Error): Promise<never> {
  throw error;
}
const blocked = (usage: Record<string, number> = {}) =>
  new GenerationBlockedError(
    { usage } as unknown as ConstructorParameters<typeof GenerationBlockedError>[0],
    'Generation blocked: SAFETY',
    'FAILED_PRECONDITION',
  );

async function* blockedStream() {
  await Promise.resolve();
  yield* [];
  throw blocked();
}

async function* partway() {
  await Promise.resolve();
  yield { text: 'Half an answer' };
  throw blocked();
}

async function* chunks(...texts: string[]) {
  for (const text of texts) yield { text };
}

const ask = (question: string, onText: (text: string) => void = () => undefined) =>
  new GenkitGeminiModel('k', 'gemini-3.5-flash-lite').stream(
    { system: 's', history: [], question, signal: new AbortController().signal },
    onText,
  );

describe('GenkitGeminiModel', () => {
  it('sends the rules, the history and the question to the named model with the abort signal', async () => {
    mocks.generateStream.mockReturnValue({
      stream: chunks('Your ', 'marks are ', '', 'fine.'),
      response: Promise.resolve({
        text: 'Your marks are fine.',
        usage: { inputTokens: 120, outputTokens: 6 },
      }),
    });
    const model = new GenkitGeminiModel('unit-test-key-not-real', 'gemini-3.5-flash-lite');
    expect(mocks.googleAI).toHaveBeenCalledWith({ apiKey: 'unit-test-key-not-real' });
    const signal = new AbortController().signal;
    const pieces: string[] = [];
    const answer = await model.stream(
      {
        system: 'rules',
        history: [
          { role: 'user', text: 'Hi' },
          { role: 'assistant', text: 'Hello' },
        ],
        question: 'How are my marks?',
        signal,
      },
      (text) => pieces.push(text),
    );
    expect(pieces).toEqual(['Your ', 'marks are ', 'fine.']);
    expect(answer).toEqual({
      text: 'Your marks are fine.',
      cut: false,
      inputTokens: 120,
      outputTokens: 6,
    });
    expect(mocks.generateStream).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'model:gemini-3.5-flash-lite',
        system: 'rules',
        prompt: 'How are my marks?',
        abortSignal: signal,
        messages: [
          { role: 'user', content: [{ text: 'Hi' }] },
          { role: 'model', content: [{ text: 'Hello' }] },
        ],
        config: expect.objectContaining({
          maxOutputTokens: 2048,
          thinkingConfig: { thinkingLevel: 'MINIMAL' },
          safetySettings: expect.arrayContaining([
            { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_LOW_AND_ABOVE' },
            { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
          ]),
        }),
      }),
    );
  });

  it('counts the hidden thinking as output, because it is billed as output', async () => {
    mocks.generateStream.mockReturnValue({
      stream: chunks('Yes.'),
      response: Promise.resolve({
        text: 'Yes.',
        usage: { inputTokens: 40, outputTokens: 2, thoughtsTokens: 15 },
      }),
    });
    const model = new GenkitGeminiModel('k', 'gemini-3.5-flash-lite');
    const signal = new AbortController().signal;
    await expect(
      model.stream({ system: 's', history: [], question: 'q', signal }, () => undefined),
    ).resolves.toEqual({ text: 'Yes.', cut: false, inputTokens: 40, outputTokens: 17 });
  });

  it('sends no sampling setting, which this model has deprecated', async () => {
    mocks.generateStream.mockReturnValue({
      stream: chunks(),
      response: Promise.resolve({ text: '', usage: {} }),
    });
    const model = new GenkitGeminiModel('k', 'gemini-3.5-flash-lite');
    const signal = new AbortController().signal;
    await model.stream({ system: 's', history: [], question: 'q', signal }, () => undefined);
    const [sent] = mocks.generateStream.mock.lastCall as [{ config: object }];
    expect(Object.keys(sent.config).toSorted()).toEqual([
      'maxOutputTokens',
      'safetySettings',
      'thinkingConfig',
    ]);
  });

  it('counts missing token numbers as none', async () => {
    mocks.generateStream.mockReturnValue({
      stream: chunks(),
      response: Promise.resolve({ text: '', usage: {} }),
    });
    const model = new GenkitGeminiModel('k', 'gemini-3.5-flash-lite');
    const signal = new AbortController().signal;
    await expect(
      model.stream({ system: 's', history: [], question: 'q', signal }, () => undefined),
    ).resolves.toEqual({ text: '', cut: false, inputTokens: 0, outputTokens: 0 });
  });

  it('reports a blocked question or answer with what to tell the person and what it cost', async () => {
    mocks.generateStream.mockReturnValue({
      stream: chunks(),
      response: rejected(blocked({ inputTokens: 90, outputTokens: 0 })),
    });
    const error = await ask('q').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AiBlocked);
    expect(error).toMatchObject({ answer: BLOCKED_ANSWER, inputTokens: 90, outputTokens: 0 });
    expect(BLOCKED_ANSWER).toContain('14416');
  });

  it('answers a blocked question in the language it is written in, so a child in distress can read it', async () => {
    mocks.generateStream.mockReturnValue({ stream: chunks(), response: rejected(blocked()) });
    const question = 'मुझे बहुत डर लग रहा है';
    const error = (await ask(question).catch((caught: unknown) => caught)) as AiBlocked;
    expect(error.answer).toBe(blockedAnswerFor(question));
    expect(error.answer).toContain('14416');
    expect(error.answer).not.toBe(BLOCKED_ANSWER);
  });

  it('does the same when the library throws from the stream itself, also part way', async () => {
    mocks.generateStream.mockReturnValue({
      stream: blockedStream(),
      response: rejected(blocked()),
    });
    await expect(ask('q')).rejects.toBeInstanceOf(AiBlocked);
    mocks.generateStream.mockReturnValue({ stream: partway(), response: rejected(blocked()) });
    const pieces: string[] = [];
    await expect(ask('q', (text) => pieces.push(text))).rejects.toBeInstanceOf(AiBlocked);
    expect(pieces).toEqual(['Half an answer']);
  });

  it('says when the answer stopped at the limit of output tokens', async () => {
    for (const [finishReason, cut] of [
      ['length', true],
      ['stop', false],
    ] as const) {
      mocks.generateStream.mockReturnValue({
        stream: chunks('Hi'),
        response: Promise.resolve({ text: 'Hi', finishReason, usage: {} }),
      });
      await expect(ask('q')).resolves.toMatchObject({ cut });
    }
  });

  it('does not take any other error for a block', async () => {
    mocks.generateStream.mockReturnValue({
      stream: chunks(),
      response: rejected(new Error('network down')),
    });
    const model = new GenkitGeminiModel('k', 'gemini-3.5-flash-lite');
    const signal = new AbortController().signal;
    await expect(
      model.stream({ system: 's', history: [], question: 'q', signal }, () => undefined),
    ).rejects.toThrow('network down');
  });
});
