import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { Clock } from '../../common/time/clock.js';

/** API design 18.4 rule 7 (Proposed): 5 imports a minute for one person. */
export const IMPORTS_PER_MINUTE = 5;
const WINDOW_MS = 60_000;

/**
 * The limit on FIL-04 for one person, counted for every try, refused or not, because a refused one still makes the
 * server look something up. It is kept in memory of one API task, so a person with several tasks behind the balancer
 * may do a few more; it is a guard on what the server fetches, not a quota.
 */
@Injectable()
export class ImportLimiter {
  private readonly tries = new Map<string, number[]>();

  constructor(private readonly clock: Clock) {}

  /** Counts a try; 429 `RATE_LIMITED` with the seconds to wait when it is over the limit. */
  check(userId: string): void {
    const now = this.clock.now().getTime();
    // People whose tries are all older than the window are forgotten, so the map does not grow with every person who ever imported.
    for (const [person, times] of this.tries) {
      if (times.every((at) => now - at >= WINDOW_MS)) this.tries.delete(person);
    }
    const recent = (this.tries.get(userId) ?? []).filter((at) => now - at < WINDOW_MS);
    if (recent.length >= IMPORTS_PER_MINUTE) {
      this.tries.set(userId, recent);
      throw new AppException(HttpStatus.TOO_MANY_REQUESTS, ErrorCode.RATE_LIMITED, {
        retryAfterSeconds: Math.ceil((recent[0]! + WINDOW_MS - now) / 1000),
      });
    }
    recent.push(now);
    this.tries.set(userId, recent);
  }
}
