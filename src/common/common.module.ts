import { Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE, DiscoveryModule } from '@nestjs/core';
import { PolicyGuard } from './auth/policy.guard.js';
import { PolicyRegistry } from './auth/policy-registry.js';
import { AllExceptionsFilter } from './http/all-exceptions.filter.js';
import { AppVersionGuard } from './http/app-version.guard.js';
import { ContentTypeGuard } from './http/content-type.guard.js';
import { PersonRateLimitGuard } from './http/person-rate-limit.guard.js';
import {
  PERSON_RATE_LIMITS,
  PERSON_RATE_WINDOWS,
  PersonRateLimiter,
} from './http/person-rate-limiter.js';
import { ResponseEnvelopeInterceptor } from './http/response-envelope.interceptor.js';
import { Clock, SystemClock } from './time/clock.js';
import { createValidationPipe, TrimStringsPipe } from './validation/validation.js';

/**
 * Cross-cutting pieces every request goes through, in this order:
 * app version → policy → per-user limit → content type (guards), trim → validate (pipes),
 * envelope (interceptor), and the error envelope (filter).
 */
@Global()
@Module({
  imports: [DiscoveryModule],
  providers: [
    { provide: Clock, useClass: SystemClock },
    PolicyRegistry,
    { provide: PERSON_RATE_LIMITS, useValue: PERSON_RATE_WINDOWS },
    PersonRateLimiter,
    // Order matters: a client too old to work gets 426 first, then who is
    // calling (401/403) is settled, then how often they call (429), before
    // what they sent (415).
    { provide: APP_GUARD, useClass: AppVersionGuard },
    { provide: APP_GUARD, useClass: PolicyGuard },
    { provide: APP_GUARD, useClass: PersonRateLimitGuard },
    { provide: APP_GUARD, useClass: ContentTypeGuard },
    { provide: APP_PIPE, useClass: TrimStringsPipe },
    { provide: APP_PIPE, useFactory: createValidationPipe },
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
  exports: [Clock, PolicyRegistry],
})
export class CommonModule {}
