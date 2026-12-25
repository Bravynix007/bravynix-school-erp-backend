import { HttpStatus, Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import { requireVersion } from '../../common/http/require-version.js';
import { Clock } from '../../common/time/clock.js';
import { fieldError } from '../../common/validation/field-error.js';
import { AuditService, type AuditValues } from '../audit/index.js';
import { DatabaseService, platformTenant, type Tx } from '../database/index.js';
import { ExportsService } from '../exports/index.js';
import {
  BackgroundMailer,
  GrantDirectory,
  MfaService,
  PersonDirectory,
} from '../identity/index.js';
import {
  DeletionStatus,
  SOCIETY_DEACTIVATED,
  SocietyDeletionRecords,
  type DeletionRow,
} from '../tenancy/index.js';
import { deletionCancelledEmail, deletionScheduledEmail } from './society-deletion-email.js';
import type { ScheduleDeletionDto, SkippedExportDto } from './society-deletion.dto.js';
import { SocietyDeletionRepository } from './society-deletion.repository.js';
import {
  deletionStatusResource,
  type DeletionPreview,
  type DeletionStatusResource,
} from './society-deletion.resource.js';
import { deletionDueAt, isNameConfirmed } from './society-deletion.rules.js';

/** An Institution scheduled without an export, as the audit entry keeps it. */
type Skipped = SkippedExportDto & { name: string };

const invalidState = (): AppException => AppException.conflict(ErrorCode.INVALID_STATE);

/** Only a deactivated Society with no deletion under way can be looked over for one, or scheduled. */
function requireDeletable(society: DeletionRow): void {
  if (society.status !== 0 || society.deletion_status !== DeletionStatus.None) {
    throw invalidState();
  }
}

/**
 * PLT-61 to PLT-64 (API design 10.4m): Super Admin looks over, schedules, cancels and follows the deletion of a
 * departed Society. The deletion itself is the worker's (`SocietyPurgeProcessor`).
 */
@Injectable()
export class SocietyDeletionService {
  constructor(
    private readonly database: DatabaseService,
    private readonly records: SocietyDeletionRecords,
    private readonly purge: SocietyDeletionRepository,
    private readonly exports: ExportsService,
    private readonly people: PersonDirectory,
    private readonly grants: GrantDirectory,
    private readonly mfa: MfaService,
    private readonly audit: AuditService,
    private readonly mailer: BackgroundMailer,
    private readonly clock: Clock,
  ) {}

  /** PLT-61: what each Institution holds, its latest export, and whose logins would go or stay. */
  async preview(principal: Principal, societyId: string): Promise<DeletionPreview> {
    const found = await this.database.transaction(
      platformTenant(principal, societyId),
      async (tx) => {
        requireDeletable(await this.mustFind(tx, societyId));
        return {
          institutions: await this.records.institutions(tx, societyId),
          contents: await this.purge.contents(tx, societyId),
          exports: await this.exports.latestCompleted(tx, societyId),
          accounts: await this.purge.accounts(tx, societyId),
        };
      },
    );
    const kept = found.accounts.flatMap(({ userId, keptReason }) =>
      keptReason === null ? [] : [{ userId, reason: keptReason }],
    );
    const names = await this.people.describe(kept.map((account) => account.userId));
    return {
      institutions: found.institutions.map(({ id, name, code }) => {
        const latest = found.exports.get(id);
        return {
          id,
          name,
          code,
          ...found.contents.get(id)!,
          latestExport: latest ? { id: latest.id, finishedAt: latest.at.toISOString() } : null,
        };
      }),
      peopleRemoved: found.accounts.length - kept.length,
      peopleKept: kept.map(({ userId, reason }) => ({
        id: userId,
        displayName: names.get(userId)!.displayName,
        reason,
      })),
    };
  }

  /**
   * PLT-62: schedules the deletion 30 days out. The Society is deactivated, its name is typed, each Institution has a
   * finished export or a reason why not, and the Super Admin types a fresh authenticator code, checked last so that a
   * request refused for anything else does not spend it. The Owners are emailed.
   */
  async schedule(
    principal: Principal,
    societyId: string,
    body: ScheduleDeletionDto,
  ): Promise<{ id: string; deletionStatus: 1; deletionDueAt: string }> {
    const tenant = platformTenant(principal, societyId);
    const skipped = await this.database.transaction(tenant, async (tx) => {
      const society = await this.mustFind(tx, societyId);
      requireVersion(society, body.version);
      requireDeletable(society);
      if (!isNameConfirmed(body.confirmName, society.name)) {
        throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.CONFIRMATION_MISMATCH, {
          errors: [fieldError('confirmName', ErrorCode.CONFIRMATION_MISMATCH)],
        });
      }
      return this.skippedExports(tx, societyId, body.skippedExports ?? []);
    });
    await this.mfa.confirm(principal.personId, body.totpCode);

    const now = this.clock.now();
    const dueAt = deletionDueAt(now);
    const name = await this.database.transaction(tenant, async (tx) => {
      const society = await this.mustFind(tx, societyId, true);
      requireVersion(society, body.version);
      requireDeletable(society);
      await this.records.schedule(tx, societyId, { at: now, dueAt, by: principal.personId });
      await this.record(tx, 'society.deletion_schedule', societyId, {
        before: { deletion_status: DeletionStatus.None },
        after: {
          deletion_status: DeletionStatus.Scheduled,
          deletion_due_at: dueAt.toISOString(),
          skippedExports: skipped,
        },
      });
      return society.name;
    });
    for (const email of await this.grants.ownerEmails(societyId, SOCIETY_DEACTIVATED)) {
      this.mailer.send(deletionScheduledEmail(email, name, dueAt));
    }
    return {
      id: societyId,
      deletionStatus: DeletionStatus.Scheduled,
      deletionDueAt: dueAt.toISOString(),
    };
  }

  /** PLT-63: calls off a deletion that has not started; the Society stays deactivated. The Owners are emailed. */
  async cancel(
    principal: Principal,
    societyId: string,
  ): Promise<{ id: string; deletionStatus: 0 }> {
    const name = await this.database.transaction(
      platformTenant(principal, societyId),
      async (tx) => {
        const society = await this.mustFind(tx, societyId, true);
        if (society.deletion_status !== DeletionStatus.Scheduled) throw invalidState();
        await this.records.cancel(tx, societyId, principal.personId);
        await this.record(tx, 'society.deletion_cancel', societyId, {
          before: {
            deletion_status: DeletionStatus.Scheduled,
            deletion_due_at: society.deletion_due_at!.toISOString(),
          },
          after: { deletion_status: DeletionStatus.None, deletion_due_at: null },
        });
        return society.name;
      },
    );
    for (const email of await this.grants.ownerEmails(societyId, SOCIETY_DEACTIVATED)) {
      this.mailer.send(deletionCancelledEmail(email, name));
    }
    return { id: societyId, deletionStatus: DeletionStatus.None };
  }

  /** PLT-64: the state, the dates and, while it runs, the progress. A deleted Society still answers. */
  async status(principal: Principal, societyId: string): Promise<DeletionStatusResource> {
    const row = await this.database.transaction(platformTenant(principal, societyId), (tx) =>
      this.mustFind(tx, societyId),
    );
    const people = await this.people.describe([row.deletion_scheduled_by]);
    return deletionStatusResource(row, people.get(row.deletion_scheduled_by ?? ''));
  }

  /**
   * The Institutions scheduled without an export, with why. Each Institution without a finished one must be named; a
   * name that is no Institution of the Society is refused.
   */
  private async skippedExports(
    tx: Tx,
    societyId: string,
    given: readonly SkippedExportDto[],
  ): Promise<Skipped[]> {
    const institutions = await this.records.institutions(tx, societyId);
    const names = new Map(institutions.map(({ id, name }) => [id, name]));
    const unknown = given.flatMap(({ institutionId }, index) =>
      names.has(institutionId)
        ? []
        : [
            fieldError(
              `skippedExports[${index.toString()}].institutionId`,
              FieldErrorCode.INVALID_VALUE,
            ),
          ],
    );
    if (unknown.length > 0) throw AppException.validation(unknown);

    const exported = await this.exports.latestCompleted(tx, societyId);
    const explained = new Set(given.map((entry) => entry.institutionId));
    const missing = institutions.filter(({ id }) => !exported.has(id) && !explained.has(id));
    if (missing.length > 0) {
      throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.EXPORT_MISSING, {
        details: { institutions: missing.map(({ id, name }) => ({ id, name })) },
      });
    }
    return given.map(({ institutionId, reason }) => ({
      institutionId,
      name: names.get(institutionId)!,
      reason,
    }));
  }

  private async mustFind(tx: Tx, id: string, lock = false): Promise<DeletionRow> {
    const found = await this.records.find(tx, id, lock);
    if (!found) throw AppException.notFound();
    return found;
  }

  private record(
    tx: Tx,
    action: string,
    societyId: string,
    values: { before: AuditValues; after: AuditValues },
  ): Promise<string> {
    return this.audit.record(tx, {
      action,
      institutionId: null,
      societyId,
      entityType: 'society',
      entityId: societyId,
      ...values,
    });
  }
}
