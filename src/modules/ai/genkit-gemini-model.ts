import { googleAI } from '@genkit-ai/google-genai';
import { genkit, type Genkit } from 'genkit';
import { AiModel, type AiModelAnswer, type AiModelRequest } from './ai-model.js';
import { BLOCKED_ANSWER } from './ai-prompt.js';

/** A short, steady answer: the rules ask for under 60 words about records and under 150 for learning. */
const MAX_OUTPUT_TOKENS = 600;
const TEMPERATURE = 0.3;
/**
 * A children's app does not leave this to the provider's defaults. Sexual content is blocked at the lowest level; the
 * others at the middle one, so a history lesson about a war or a riot is still answered. A question or an answer the
 * provider blocks gets `BLOCKED_ANSWER`, because the person may be asking for help.
 */
const SAFETY_SETTINGS = [
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_LOW_AND_ABOVE' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
] as const;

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
      // The answer is short: no hidden "thinking" tokens to pay for or wait for.
      config: {
        temperature: TEMPERATURE,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        safetySettings: SAFETY_SETTINGS.map((setting) => ({ ...setting })),
        thinkingConfig: { thinkingBudget: 0 },
      },
      abortSignal: request.signal,
    });
    for await (const chunk of stream) {
      if (chunk.text) onText(chunk.text);
    }
    const done = await response;
    if (done.finishReason === 'blocked' && done.text === '') {
      onText(BLOCKED_ANSWER);
      return {
        text: BLOCKED_ANSWER,
        inputTokens: done.usage.inputTokens ?? 0,
        outputTokens: done.usage.outputTokens ?? 0,
      };
    }
    return {
      text: done.text,
      inputTokens: done.usage.inputTokens ?? 0,
      outputTokens: done.usage.outputTokens ?? 0,
    };
  }
}
