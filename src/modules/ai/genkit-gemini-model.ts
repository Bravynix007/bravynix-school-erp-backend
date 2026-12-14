import { googleAI } from '@genkit-ai/google-genai';
import { genkit, type Genkit } from 'genkit';
import { AiModel, type AiModelAnswer, type AiModelRequest } from './ai-model.js';

/** A short, steady answer: the rules ask for under 60 words about records and under 150 for learning. */
const MAX_OUTPUT_TOKENS = 600;
const TEMPERATURE = 0.3;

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
        thinkingConfig: { thinkingBudget: 0 },
      },
      abortSignal: request.signal,
    });
    for await (const chunk of stream) {
      if (chunk.text) onText(chunk.text);
    }
    const done = await response;
    return {
      text: done.text,
      inputTokens: done.usage.inputTokens ?? 0,
      outputTokens: done.usage.outputTokens ?? 0,
    };
  }
}
