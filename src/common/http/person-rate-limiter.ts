import { Inject, Injectable } from '@nestjs/common';
import { Clock } from '../time/clock.js';

/** One limit: at most `limit` calls of one person in any `windowMs`. */
export interface RateWindow {
  windowMs: number;
  limit: number;
}

/**
 * The per-user limits of API design 18.1 (SDD NFR-06, 13.7): 40 a second, 200 per 10 seconds, 600 a minute. The short
 * window is wide because the app opens some screens with a burst: the section picker reads the years, the classes and
 * then every class's sections at once, and photo lists ask one link per face.
 */
export const PERSON_RATE_WINDOWS: readonly RateWindow[] = [
  { windowMs: 1_000, limit: 40 },
  { windowMs: 10_000, limit: 200 },
  { windowMs: 60_000, limit: 600 },
];

/** The windows the limiter applies; tests of other features replace them with none. */
export const PERSON_RATE_LIMITS = Symbol('PERSON_RATE_LIMITS');

/** How often, in admitted calls, people with no call left in the longest window are forgotten. */
const FORGET_EVERY = 1_000;

/**
 * Counts each person's calls in this process's memory (SDD 13.7, ADR-13): with two API instances a person can reach up
 * to twice the limit, which the SDD accepts until Redis is added. The windows slide: a call is refused when the window
 * that ends now already holds the limit. A refused call is not counted, so a client that waits for `Retry-After` gets
 * through.
 */
@Injectable()
export class PersonRateLimiter {
  /** The times of each person's admitted calls inside the longest window, oldest first. */
  private readonly calls = new Map<string, number[]>();
  private readonly longestMs: number;
  private admitted = 0;

  constructor(
    private readonly clock: Clock,
    @Inject(PERSON_RATE_LIMITS) private readonly windows: readonly RateWindow[],
  ) {
    this.longestMs = Math.max(0, ...windows.map((window) => window.windowMs));
  }

  /** Counts the call and answers null, or answers the whole seconds to wait and does not count it. */
  take(personId: string): number | null {
    if (this.windows.length === 0) return null;
    const now = this.clock.now().getTime();
    const times = (this.calls.get(personId) ?? []).filter((at) => at > now - this.longestMs);

    let waitMs = 0;
    for (const { windowMs, limit } of this.windows) {
      const inWindow = times.filter((at) => at > now - windowMs);
      if (inWindow.length >= limit) {
        // The window frees a place when its oldest call that still counts leaves it.
        const freedAt = inWindow[inWindow.length - limit]! + windowMs;
        waitMs = Math.max(waitMs, freedAt - now);
      }
    }
    if (waitMs > 0) {
      this.calls.set(personId, times);
      return Math.ceil(waitMs / 1000);
    }

    times.push(now);
    this.calls.set(personId, times);
    this.admitted += 1;
    if (this.admitted % FORGET_EVERY === 0) this.forget(now);
    return null;
  }

  private forget(now: number): void {
    for (const [personId, times] of this.calls) {
      if (times.every((at) => at <= now - this.longestMs)) this.calls.delete(personId);
    }
  }
}
