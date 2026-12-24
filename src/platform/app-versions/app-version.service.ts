import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { authorIdsOf } from '../../common/http/author-stamps.js';
import { FieldErrorCode } from '../../common/http/error-codes.js';
import {
  MinimumAppVersions,
  type AppPlatform,
  type MinimumAppVersion,
} from '../../common/http/minimum-app-versions.js';
import { requireVersion } from '../../common/http/require-version.js';
import { Clock } from '../../common/time/clock.js';
import { fieldError } from '../../common/validation/field-error.js';
import { AuditService, type AuditValues } from '../audit/index.js';
import { DatabaseService, platformTenant, type Db } from '../database/index.js';
import { PersonDirectory } from '../identity/index.js';
import type { UpdateAppVersionDto } from './app-version.dto.js';
import { AppVersionRepository, type AppVersionRow } from './app-version.repository.js';
import { appVersionResource, type AppVersionResource } from './app-version.resource.js';

/** How long one instance answers the version gate from memory before it reads the table again. */
export const GATE_CACHE_MS = 30_000;

type Forced = ReadonlyMap<AppPlatform, MinimumAppVersion>;

function forcedBy(rows: readonly AppVersionRow[]): Forced {
  return new Map(
    rows.flatMap((row) =>
      row.minimum_version === null || row.update_url === null
        ? []
        : [[row.platform, { minimumVersion: row.minimum_version, updateUrl: row.update_url }]],
    ),
  );
}

function auditView(row: AppVersionRow): AuditValues {
  return {
    platform: row.platform,
    minimumVersion: row.minimum_version,
    updateUrl: row.update_url,
  };
}

/**
 * The oldest app version that may call the API (API design 5.2, PLT-57, PLT-58). The version gate asks on every
 * mobile call, so the answer is kept in memory for half a minute: a change holds at once on the instance that
 * made it and within that time on the others.
 */
@Injectable()
export class AppVersionService implements MinimumAppVersions {
  /** The read itself is kept, not its answer: the calls that arrive while it runs share it. */
  private cache: { forced: Promise<Forced>; readAt: number } | null = null;

  constructor(
    private readonly database: DatabaseService,
    private readonly versions: AppVersionRepository,
    private readonly persons: PersonDirectory,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  async find(platform: AppPlatform): Promise<MinimumAppVersion | null> {
    const now = this.clock.now().getTime();
    if (!this.cache || now - this.cache.readAt >= GATE_CACHE_MS) {
      const entry = { forced: this.versions.list(this.database.db).then(forcedBy), readAt: now };
      this.cache = entry;
      // A read that failed is not kept, so the next call tries again. Its callers get the error below.
      entry.forced.catch(() => {
        if (this.cache === entry) this.cache = null;
      });
    }
    return (await this.cache.forced).get(platform) ?? null;
  }

  /** PLT-57: both platforms, Android first. */
  async list(principal: Principal): Promise<AppVersionResource[]> {
    return this.database.transaction(platformTenant(principal), async (tx) =>
      this.resources(tx, await this.versions.list(tx)),
    );
  }

  /**
   * PLT-58: `version` is checked first (409 `VERSION_CONFLICT`). A request that leaves both values as they are
   * writes nothing: no new version, no audit entry.
   */
  async update(
    principal: Principal,
    platform: AppPlatform,
    body: UpdateAppVersionDto,
  ): Promise<AppVersionResource> {
    if (body.minimumVersion !== null && body.updateUrl === null) {
      throw AppException.validation([fieldError('updateUrl', FieldErrorCode.REQUIRED)]);
    }
    const resource = await this.database.transaction(platformTenant(principal), async (tx) => {
      let row = await this.versions.lock(tx, platform);
      requireVersion(row, body.version);
      if (row.minimum_version !== body.minimumVersion || row.update_url !== body.updateUrl) {
        const before = auditView(row);
        row = await this.versions.save(tx, platform, {
          minimum_version: body.minimumVersion,
          update_url: body.updateUrl,
        });
        await this.audit.record(tx, {
          action: 'app_version.update',
          societyId: null,
          institutionId: null,
          entityType: 'app_versions',
          entityId: row.id,
          before,
          after: auditView(row),
        });
      }
      const [updated] = await this.resources(tx, [row]);
      return updated!;
    });
    this.cache = null;
    return resource;
  }

  private async resources(db: Db, rows: readonly AppVersionRow[]): Promise<AppVersionResource[]> {
    const people = await this.persons.describe(authorIdsOf(rows), db);
    return rows.map((row) => appVersionResource(row, people));
  }
}
