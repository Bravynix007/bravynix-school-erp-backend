import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { AppException } from '../../common/http/app-exception.js';
import { AppConfig } from '../../config/app-config.js';
import { bootstrapTokenMatches } from './bootstrap-token.js';
import { PublicCallLimiter } from './public-call-limiter.js';
import { requestIp } from './request-ip.js';

/**
 * Who may reach PLT-49. A guard, so it answers before the body is validated: a caller without the token learns nothing
 * about the route or its fields. While `BOOTSTRAP_TOKEN` is unset the answer is 404 `NOT_FOUND` whatever is sent, and
 * nothing is counted, so it cannot be told from a route that does not exist. While it is set every call counts toward
 * the per-IP limit, and a missing or wrong token is 403 `FORBIDDEN`.
 */
@Injectable()
export class BootstrapGuard implements CanActivate {
  constructor(
    private readonly config: AppConfig,
    private readonly limiter: PublicCallLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const expected = this.config.env.BOOTSTRAP_TOKEN;
    if (expected === undefined) throw AppException.notFound();
    await this.limiter.check(requestIp());
    const given = context.switchToHttp().getRequest<Request>().headers['x-bootstrap-token'];
    if (typeof given !== 'string' || !bootstrapTokenMatches(given, expected)) {
      throw AppException.forbidden();
    }
    return true;
  }
}
