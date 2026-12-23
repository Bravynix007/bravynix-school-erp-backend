import { HttpStatus, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/policy.guard.js';
import { AppException } from './app-exception.js';
import { ErrorCode } from './error-codes.js';
import { PersonRateLimiter } from './person-rate-limiter.js';

/**
 * The per-user limit (API design 18.1): runs after the policy guard, so it counts only a person it has signed in.
 * Public calls have their own per-IP limits. Over the limit is 429 `RATE_LIMITED` with `Retry-After`.
 */
@Injectable()
export class PersonRateLimitGuard implements CanActivate {
  constructor(private readonly limiter: PersonRateLimiter) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    const { principal } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!principal) return true;
    const retryAfterSeconds = this.limiter.take(principal.personId);
    if (retryAfterSeconds !== null) {
      throw new AppException(HttpStatus.TOO_MANY_REQUESTS, ErrorCode.RATE_LIMITED, {
        retryAfterSeconds,
      });
    }
    return true;
  }
}
