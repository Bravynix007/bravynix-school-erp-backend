import { Injectable } from '@nestjs/common';
import { RoleCode } from '../../common/auth/roles.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { Clock } from '../../common/time/clock.js';
import { AppConfig } from '../../config/app-config.js';
import { AuditService } from '../audit/index.js';
import { DatabaseService } from '../database/index.js';
import type { SeatKind } from './account-directory.js';
import { AccountDirectory } from './account-directory.js';
import { AccountRepository } from './account.repository.js';
import { superAdminResource, type SuperAdminResource } from './account.resource.js';
import { maskEmail } from './account-rules.js';
import type { BootstrapSuperAdminDto } from './bootstrap.dto.js';
import { bootstrapTokenMatches } from './bootstrap-token.js';
import { PublicCallLimiter } from './public-call-limiter.js';
import { requestIp } from './request-ip.js';

const SUPER_ADMIN_SEAT: SeatKind = { roleCode: RoleCode.SuperAdmin, societyId: null };

/**
 * PLT-49 (API design 10.4d): makes the very first Super Admin, for a platform that has none and so has nobody who
 * could call PLT-13. It is open only while `BOOTSTRAP_TOKEN` is set and no Super Admin holds a seat; the token is the
 * only credential, kept in Secret Manager. The grant is PLT-13's own (`AccountDirectory.grant`), so the person gets
 * seat 1, the welcome mail, and signs in as every Super Admin does: an emailed code, then an authenticator.
 */
@Injectable()
export class BootstrapService {
  constructor(
    private readonly database: DatabaseService,
    private readonly accounts: AccountRepository,
    private readonly directory: AccountDirectory,
    private readonly audit: AuditService,
    private readonly limiter: PublicCallLimiter,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  /**
   * 404 `NOT_FOUND` while no token is configured (the route does not exist as far as a caller can tell); 403
   * `FORBIDDEN` for a missing or wrong token; 409 `BOOTSTRAP_CLOSED` once any Super Admin holds a seat;
   * 409 `ROLE_CONFLICT` when the email belongs to a Society Owner.
   */
  async createFirstSuperAdmin(
    token: string | undefined,
    body: BootstrapSuperAdminDto,
  ): Promise<SuperAdminResource> {
    // Every call counts toward the per-IP limit, first, so a wrong guess costs the same as a right one.
    await this.limiter.check(requestIp());
    const expected = this.config.env.BOOTSTRAP_TOKEN;
    if (expected === undefined) throw AppException.notFound();
    if (!bootstrapTokenMatches(token, expected)) throw AppException.forbidden();

    const now = this.clock.now();
    const created = await this.database.transaction({}, async (tx) => {
      // The seat lock is the same one PLT-13 and PLT-14 take, so two bootstrap calls (or one beside PLT-13) cannot both pass.
      await this.accounts.lockSeats(tx, RoleCode.SuperAdmin, null);
      if ((await this.accounts.takenSeats(tx, RoleCode.SuperAdmin, null)).length > 0) {
        throw AppException.conflict(ErrorCode.BOOTSTRAP_CLOSED);
      }
      const person = await this.directory.grant(tx, SUPER_ADMIN_SEAT, body, null, now);
      await this.audit.record(tx, {
        action: 'super_admin.bootstrap',
        institutionId: null,
        societyId: null,
        entityType: 'user',
        entityId: person.id,
        after: { email: maskEmail(person.email), seat_no: person.seatNo },
      });
      const user = await this.accounts.findById(tx, person.id);
      return { person, user: user! };
    });
    this.directory.welcome(created.person, SUPER_ADMIN_SEAT, null);
    return superAdminResource(
      { user: created.user, seatNo: created.person.seatNo, grantedAt: now },
      false,
    );
  }
}
