import { BLOCKED_ANSWER } from './ai-prompt.js';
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
vi.mock('genkit', () => ({
  genkit: (options: Record<string, unknown>) => {
    mocks.genkit(options);
    return { generateStream: mocks.generateStream };
  },
}));

async function* chunks(...texts: string[]) {
  for (const text of texts) yield { text };
}

describe('GenkitGeminiModel', () => {
  it('sends the rules, the history and the question to the named model with the abort signal', async () => {
    mocks.generateStream.mockReturnValue({
      stream: chunks('Your ', 'marks are ', '', 'fine.'),
      response: Promise.resolve({
        text: 'Your marks are fine.',
        usage: { inputTokens: 120, outputTokens: 6 },
      }),
    });
    const model = new GenkitGeminiModel('unit-test-key-not-real', 'gemini-2.5-flash');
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
    expect(answer).toEqual({ text: 'Your marks are fine.', inputTokens: 120, outputTokens: 6 });
    expect(mocks.generateStream).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'model:gemini-2.5-flash',
        system: 'rules',
        prompt: 'How are my marks?',
        abortSignal: signal,
        messages: [
          { role: 'user', content: [{ text: 'Hi' }] },
          { role: 'model', content: [{ text: 'Hello' }] },
        ],
        config: expect.objectContaining({
          thinkingConfig: { thinkingBudget: 0 },
          safetySettings: expect.arrayContaining([
            { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_LOW_AND_ABOVE' },
            { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
          ]),
        }),
      }),
    );
  });

  it('counts missing token numbers as none', async () => {
    mocks.generateStream.mockReturnValue({
      stream: chunks(),
      response: Promise.resolve({ text: '', usage: {} }),
    });
    const model = new GenkitGeminiModel('k', 'gemini-2.5-flash');
    const signal = new AbortController().signal;
    await expect(
      model.stream({ system: 's', history: [], question: 'q', signal }, () => undefined),
    ).resolves.toEqual({ text: '', inputTokens: 0, outputTokens: 0 });
  });

  it('answers with the safe text, and counts it, when the provider blocks the question or the answer', async () => {
    mocks.generateStream.mockReturnValue({
      stream: chunks(),
      response: Promise.resolve({
        text: '',
        finishReason: 'blocked',
        usage: { inputTokens: 90, outputTokens: 0 },
      }),
    });
    const model = new GenkitGeminiModel('k', 'gemini-2.5-flash');
    const signal = new AbortController().signal;
    const pieces: string[] = [];
    const answer = await model.stream({ system: 's', history: [], question: 'q', signal }, (text) =>
      pieces.push(text),
    );
    expect(pieces).toEqual([BLOCKED_ANSWER]);
    expect(answer).toEqual({ text: BLOCKED_ANSWER, inputTokens: 90, outputTokens: 0 });
    expect(BLOCKED_ANSWER).toContain('14416');
  });

  it('keeps what was written when the provider stopped it part way', async () => {
    mocks.generateStream.mockReturnValue({
      stream: chunks('Half an answer'),
      response: Promise.resolve({
        text: 'Half an answer',
        finishReason: 'blocked',
        usage: { inputTokens: 5, outputTokens: 3 },
      }),
    });
    const model = new GenkitGeminiModel('k', 'gemini-2.5-flash');
    const signal = new AbortController().signal;
    await expect(
      model.stream({ system: 's', history: [], question: 'q', signal }, () => undefined),
    ).resolves.toMatchObject({ text: 'Half an answer' });
  });
});
