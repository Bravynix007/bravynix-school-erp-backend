import { Injectable } from '@nestjs/common';
import { AiModel, type AiModelAnswer, type AiModelRequest } from './ai-model.js';

/**
 * The model of development and tests: it answers a fixed line in a few pieces, and a test can set the next answer,
 * make it fail, or hold it until the call is cancelled. It records what it was asked, so a test can see what the model
 * would have been sent.
 */
@Injectable()
export class FakeAiModel extends AiModel {
  readonly name = 'fake-model';

  /** What the model was asked, oldest first. */
  readonly requests: AiModelRequest[] = [];
  private answers: string[] = [];
  private failures: Error[] = [];
  private holding = false;
  private delayMs = 0;

  /** The text of the next answer; later calls answer the default line. */
  answerNext(text: string): void {
    this.answers.push(text);
  }

  /** The next call fails with this error (a provider outage). */
  failNext(error: Error = new Error('The provider is down')): void {
    this.failures.push(error);
  }

  /** The next call sends one piece and then waits until it is cancelled. */
  holdNext(): void {
    this.holding = true;
  }

  /** Every answer from now on takes this long to start, so that questions asked together overlap. */
  slowBy(milliseconds: number): void {
    this.delayMs = milliseconds;
  }

  reset(): void {
    this.delayMs = 0;
    this.requests.length = 0;
    this.answers = [];
    this.failures = [];
    this.holding = false;
  }

  async stream(request: AiModelRequest, onText: (text: string) => void): Promise<AiModelAnswer> {
    this.requests.push(request);
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    const failure = this.failures.shift();
    if (failure) throw failure;
    if (this.holding) {
      this.holding = false;
      onText('One moment ');
      await new Promise<void>((_resolve, reject) => {
        const stop = () => reject(new Error('cancelled'));
        if (request.signal.aborted) stop();
        request.signal.addEventListener('abort', stop, { once: true });
      });
    }
    const text = this.answers.shift() ?? 'Your attendance is looking good this month.';
    // Pieces that cut words in two, as a real provider's do.
    for (let at = 0; at < text.length; at += 7) onText(text.slice(at, at + 7));
    await Promise.resolve();
    return {
      text,
      inputTokens: Math.ceil(request.system.length / 4),
      outputTokens: Math.ceil(text.length / 4),
      cut: false,
    };
  }
}
