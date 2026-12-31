import { AiBlocked } from './ai-model.js';
import { blockedAnswerFor } from './ai-prompt.js';
import { GenkitGeminiModel } from './genkit-gemini-model.js';

/**
 * The model driver with the real library under it and only the network faked: what is sent to the provider for this
 * model, and what its answers, blocks and failures become. The library chooses the provider's API by the model name, so
 * a test that fakes the library cannot tell whether a question would be sent at all.
 */

const MODEL = 'gemini-3.5-flash-lite';

/** A server-sent event stream of `events`, as the provider answers a streamed request. */
const stream = (...events: object[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });
const created = {
  event_type: 'interaction.created',
  interaction: { id: 'i1', status: 'in_progress', model: MODEL },
};
const completed = (interaction: object) => ({
  event_type: 'interaction.completed',
  interaction: { id: 'i1', ...interaction },
});
const answer = (...pieces: string[]) =>
  stream(
    created,
    { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
    ...pieces.map((text) => ({
      event_type: 'step.delta',
      index: 0,
      delta: { type: 'text', text },
    })),
    { event_type: 'step.stop', index: 0 },
    completed({
      status: 'completed',
      usage: { total_input_tokens: 40, total_output_tokens: 2, total_thought_tokens: 15 },
    }),
  );

const send = vi.fn<typeof fetch>();

async function ask(question = 'How are my marks?') {
  const pieces: string[] = [];
  const result = await new GenkitGeminiModel('unit-test-key-not-real', MODEL).stream(
    {
      system: 'rules',
      history: [
        { role: 'user', text: 'Hi' },
        { role: 'assistant', text: 'Hello' },
      ],
      question,
      signal: new AbortController().signal,
    },
    (text) => pieces.push(text),
  );
  return { result, pieces };
}

describe('GenkitGeminiModel on the wire', () => {
  beforeEach(() => {
    send.mockReset();
    vi.stubGlobal('fetch', send);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks for the model with the four limits, the least thinking and nothing stored', async () => {
    send.mockResolvedValue(answer('Your marks ', 'are fine.'));
    const { result, pieces } = await ask();
    expect(pieces).toEqual(['Your marks ', 'are fine.']);
    expect(result).toEqual({
      text: 'Your marks are fine.',
      cut: false,
      inputTokens: 40,
      outputTokens: 17,
    });

    expect(send).toHaveBeenCalledTimes(1);
    const [url, options] = send.mock.calls[0]!;
    expect(String(url)).toMatch(
      /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/interactions/,
    );
    const body = JSON.parse(options!.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: MODEL,
      system_instruction: 'rules',
      store: false,
      stream: true,
      generation_config: { thinking_level: 'minimal', max_output_tokens: 2048 },
    });
    expect(body.safety_settings).toEqual([
      { type: 'sexually_explicit', threshold: 'block_low_and_above' },
      { type: 'hate_speech', threshold: 'block_medium_and_above' },
      { type: 'harassment', threshold: 'block_medium_and_above' },
      { type: 'dangerous_content', threshold: 'block_medium_and_above' },
    ]);
    expect(body.generation_config).not.toHaveProperty('temperature');
    const sent = JSON.stringify(body.input);
    for (const text of ['Hi', 'Hello', 'How are my marks?']) expect(sent).toContain(text);
  });

  const blocked = { code: 'content_blocked', message: 'Blocked' };
  it.each([
    [
      'ends the answer as failed',
      () => stream(created, completed({ status: 'failed', errors: [blocked] })),
    ],
    [
      'sends an error in the stream',
      () => stream(created, { event_type: 'error', error: blocked }),
    ],
    ['refuses the request', () => Response.json({ error: blocked }, { status: 400 })],
  ])('reports a block, with the helplines to give, when the provider %s', async (_how, respond) => {
    send.mockResolvedValue(respond());
    const question = 'मुझे बहुत डर लग रहा है';
    const error = await ask(question).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AiBlocked);
    expect((error as AiBlocked).answer).toBe(blockedAnswerFor(question));
  });

  it.each([
    [
      'ends the answer as failed',
      () => stream(created, completed({ status: 'failed', errors: [{ code: 'internal_error' }] })),
      /Interaction failed: \[internal_error\]/,
    ],
    [
      'sends an error in the stream',
      () => stream(created, { event_type: 'error', error: { code: 'rate_limit_exceeded' } }),
      /\[rate_limit_exceeded\]/,
    ],
    [
      'refuses the request',
      () => Response.json({ error: { code: 'invalid_request' } }, { status: 400 }),
      /\[400/,
    ],
  ])(
    'fails, without the helplines, when the provider %s for anything else',
    async (_how, respond, failure) => {
      send.mockResolvedValue(respond());
      await expect(ask()).rejects.toThrow(failure);
    },
  );
});
