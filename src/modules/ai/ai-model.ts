/** One earlier message of today's chat, as the model is shown it. */
export interface AiHistoryMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface AiModelRequest {
  /** The rules and the child's summary (`ai-prompt.ts`). */
  system: string;
  history: readonly AiHistoryMessage[];
  question: string;
  /** Aborted when the phone disconnects or the answer takes too long: the call to the provider is cancelled. */
  signal: AbortSignal;
}

export interface AiModelAnswer {
  text: string;
  inputTokens: number;
  /** As the provider bills it, any hidden thinking included. */
  outputTokens: number;
  /** The answer stopped at the limit of output tokens, so its end is missing. */
  cut: boolean;
}

/**
 * The provider blocked the question or the answer under its safety rules. `answer` is what the person is told instead,
 * when nothing of an answer has reached them yet; the tokens are what the provider counted.
 */
export class AiBlocked extends Error {
  constructor(
    readonly answer: string,
    readonly inputTokens: number,
    readonly outputTokens: number,
  ) {
    super('The provider blocked the question or the answer');
  }
}

/**
 * The model behind one interface (SDD 13.6), so the provider can change: Gemini through Genkit in deployments
 * (`genkit-gemini-model.ts`), a fake in development and tests. `stream` calls `onText` with the text as it arrives,
 * in pieces of any size, and answers the whole text with its token counts; it throws `AiBlocked` when the provider blocks
 * for safety, and any other error when the provider fails or the signal aborts.
 */
export abstract class AiModel {
  /** The model's name, as the usage log keeps it. */
  abstract readonly name: string;

  abstract stream(request: AiModelRequest, onText: (text: string) => void): Promise<AiModelAnswer>;
}
