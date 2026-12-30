import { googleAI } from '@genkit-ai/google-genai';
import { GenerationBlockedError, GenkitError, genkit, type Genkit } from 'genkit';
import type { GenerationUsage } from 'genkit/model';
import { AiBlocked, AiModel, type AiModelAnswer, type AiModelRequest } from './ai-model.js';
import { blockedAnswerFor } from './ai-prompt.js';

/**
 * A short answer: the rules ask for under 60 words about records and under 150 for learning. The Indian scripts take
 * several tokens a word, so a 150-word answer in Hindi or Tamil must not be cut in the middle of a sentence. The limit
 * also covers the model's hidden "thinking" tokens. No sampling setting is sent: Gemini 3 has deprecated them.
 */
const MAX_OUTPUT_TOKENS = 2048;
/**
 * A children's app does not leave this to the provider's defaults. Sexual content is blocked at the lowest level; the
 * others at the middle one, so a history lesson about a war or a riot is still answered. A question or an answer the
 * provider blocks carries `BLOCKED_ANSWER` in the language of the question, because the person may be asking for help.
 */
const SAFETY_SETTINGS = [
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_LOW_AND_ABOVE' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
] as const;

/** The codes with which the provider says it blocked a question or an answer. */
const BLOCK_CODES = new Set([
  'content_blocked',
  'safety',
  'prohibited_content',
  'blocklist',
  'spii',
  'recitation',
  'language',
  'jailbreak',
  'model_armor',
]);

/**
 * Whether the provider blocked the question or the answer. The library reports a failed answer as
 * `GenerationBlockedError`; the same code sent as an error, in the stream or as the answer to the request, comes
 * through as a `GenkitError` that carries the provider's body.
 */
function isBlock(error: unknown): boolean {
  if (error instanceof GenerationBlockedError) return true;
  if (!(error instanceof GenkitError)) return false;
  const detail = error.detail as { error?: { code?: unknown } } | undefined;
  const code = detail?.error?.code;
  return typeof code === 'string' && BLOCK_CODES.has(code);
}

/** The tokens the provider bills: it charges thinking as output and counts it apart from the answer. */
function tokensOf(usage: GenerationUsage | undefined) {
  return {
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: (usage?.outputTokens ?? 0) + (usage?.thoughtsTokens ?? 0),
  };
}

/**
 * Gemini through Genkit (SDD 13.6). The key is the deployment's secret, passed in by the module; it is never logged,
 * never sent to a phone. The call carries the request's abort signal, so a phone that goes away or an answer that takes
 * too long cancels the call to the provider.
 */
export class GenkitGeminiModel extends AiModel {
  private readonly ai: Genkit;

  constructor(
    apiKey: string,
    readonly name: string,
  ) {
    super();
    this.ai = genkit({ plugins: [googleAI({ apiKey })] });
  }

  async stream(request: AiModelRequest, onText: (text: string) => void): Promise<AiModelAnswer> {
    const { stream, response } = this.ai.generateStream({
      model: googleAI.model(this.name),
      system: request.system,
      messages: request.history.map((message) => ({
        role: message.role === 'user' ? ('user' as const) : ('model' as const),
        content: [{ text: message.text }],
      })),
      prompt: request.question,
      // The answer is short: the least hidden "thinking" to pay for and wait for. This model cannot turn it off.
      config: {
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        safetySettings: SAFETY_SETTINGS.map((setting) => ({ ...setting })),
        thinkingConfig: { thinkingLevel: 'MINIMAL' },
      },
      abortSignal: request.signal,
    });
    // When the stream throws first, the response rejects with it and nobody awaits it: that is not a second failure.
    response.catch(() => undefined);
    try {
      for await (const chunk of stream) {
        if (chunk.text) onText(chunk.text);
      }
      const done = await response;
      return { text: done.text, cut: done.finishReason === 'length', ...tokensOf(done.usage) };
    } catch (error) {
      // The library throws when the provider blocks a question or an answer.
      if (!isBlock(error)) throw error;
      const usage =
        error instanceof GenerationBlockedError ? error.detail.response?.usage : undefined;
      const { inputTokens, outputTokens } = tokensOf(usage);
      throw new AiBlocked(blockedAnswerFor(request.question), inputTokens, outputTokens);
    }
  }
}
