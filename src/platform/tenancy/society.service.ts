import { Injectable } from '@nestjs/common';
import { changedColumns } from '../../common/http/changed-columns.js';
import { requireVersion } from '../../common/http/require-version.js';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { authorIdsOf } from '../../common/http/author-stamps.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { fieldError } from '../../common/validation/field-error.js';
import { pageMeta, pageOffset, parseSort } from '../../common/pagination/pagination.js';
import { newId } from '../../common/ids/ids.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService, type AuditValues } from '../audit/index.js';
import {
  DatabaseService,
  platformTenant,
  duplicateOn,
  isDuplicateOn,
  insertStamp,
  updateStamp,
  type Tx,
} from '../database/index.js';
import { GrantDirectory, PersonDirectory } from '../identity/index.js';
import { totalHeadCounts, type HeadCounts } from './head-counts.js';
import { InstitutionRepository } from './institution.repository.js';
import { LogoFiles } from './logo-files.js';
import type { SetLogoDto } from './logo.dto.js';
import { addressColumns, contactColumns } from './profile-columns.js';
import { DeletionStatus, requireActive, requireDeactivated } from './record-rules.js';
import {
  SOCIETY_SORT_FIELDS,
  type CreateSocietyDto,
  type ListSocietiesQueryDto,
  type UpdateSocietyDto,
} from './society.dto.js';
import { SocietyDues } from './society-dues.js';
import { SocietyOwnerService } from './society-owner.service.js';
import { SocietyRepository, type SocietyChanges, type SocietyRow } from './society.repository.js';
import {
  institutionsOf,
  societyResource,
  societySummary,
  type SocietyDetail,
  type SocietyResource,
  type SocietySummary,
} from './society.resource.js';

/** Why the grants of a deactivated Society were revoked; a reactivation can find them by it. */
export const SOCIETY_DEACTIVATED = 'society_deactivated';

/** What a Society that has never been billed owes. */
const OWES_NOTHING = '0.00';

type Profile = Partial<Omit<CreateSocietyDto, 'name' | 'code'>>;

/** The columns a request's profile fields set. An omitted field is left out; `null` clears it. */
function profileColumns(profile: Profile): SocietyChanges {
  const columns: SocietyChanges = { ...contactColumns(profile) };
  if (profile.description !== undefined) columns.description = profile.description;
  if (profile.website !== undefined) columns.website = profile.website;
  if (profile.foundedDate !== undefined) columns.founded_date = profile.foundedDate;
  if (profile.address !== undefined) Object.assign(columns, addressColumns(profile.address));
  return columns;
}

/** The Owners' refusals that belong to one email name the one in the body that is refused (API design 8). */
const BY_OWNER: readonly string[] = [ErrorCode.DUPLICATE, ErrorCode.ROLE_CONFLICT];

function atOwner(error: unknown, index: number): unknown {
  if (!(error instanceof AppException) || !BY_OWNER.includes(error.code)) return error;
  return new AppException(error.status, error.code, {
    errors: [fieldError(`owners[${String(index)}].email`, error.code)],
  });
}

/** What the audit log keeps of a Society: its own fields, nothing derived. */
function auditView(row: SocietyRow): AuditValues {
  return {
    name: row.name,
    code: row.code,
    description: row.description,
    email: row.email,
    country_code: row.country_code,
    phone_number: row.phone_number,
    website: row.website,
    founded_date: row.founded_date,
    address_line_1: row.address_line_1,
    address_line_2: row.address_line_2,
    pincode: row.pincode,
    logo_file_id: row.logo_file_id,
    status: row.status,
  };
}

/**
 * PLT-02 to PLT-06 (API design 10.4b): Super Admin looks after Societies. Every
 * change runs in one transaction with its audit entry, and the row is locked
 * for the check of `version` and state, so two admins cannot both win.
 */
@Injectable()
export class SocietyService {
  constructor(
    private readonly database: DatabaseService,
    private readonly societies: SocietyRepository,
    private readonly institutions: InstitutionRepository,
    private readonly people: PersonDirectory,
    private readonly grants: GrantDirectory,
    private readonly owners: SocietyOwnerService,
    private readonly dues: SocietyDues,
    private readonly logos: LogoFiles,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  async list(
    principal: Principal,
    query: ListSocietiesQueryDto,
  ): Promise<ApiResult<SocietySummary[]>> {
    const sort = parseSort(query.sort, SOCIETY_SORT_FIELDS, [{ field: 'name', direction: 'asc' }]);
    const { rows, total, owed, logos, counts } = await this.database.transaction(
      platformTenant(principal),
      async (tx) => {
        const page = await this.societies.page(
          tx,
          { q: query.q, statuses: query.status, blocked: query.blocked, deleted: query.deleted },
          sort,
          query.limit,
          pageOffset(query.page, query.limit),
        );
        return {
          ...page,
          owed: await this.dues.outstanding(
            tx,
            page.rows.map((row) => row.id),
          ),
          logos: await this.logosOf(tx, page.rows),
          counts: await this.headCountsOf(
            tx,
            page.rows.map((row) => row.id),
          ),
        };
      },
    );
    const people = await this.people.describe(authorIdsOf(rows));
    return ApiResult.list(
      rows.map((row) =>
        societySummary(
          row,
          people,
          owed.get(row.id) ?? OWES_NOTHING,
          logos.get(row.id) ?? null,
          counts.get(row.id)!,
        ),
      ),
      pageMeta(query.page, query.limit, total),
    );
  }

  async get(principal: Principal, id: string): Promise<SocietyDetail> {
    const { row, institutions, counts, owed, logo } = await this.database.transaction(
      platformTenant(principal),
      async (tx) => {
        const found = await this.societies.findAny(tx, id);
        if (!found) throw AppException.notFound();
        const listed = await this.societies.institutions(tx, id);
        return {
          row: found,
          institutions: listed,
          counts: await this.institutions.headCounts(
            tx,
            listed.map((institution) => institution.id),
          ),
          owed: (await this.dues.outstanding(tx, [id])).get(id) ?? OWES_NOTHING,
          logo: await this.logoOf(tx, found),
        };
      },
    );
    const owners = await this.grants.societyOwners(id);
    return {
      ...(await this.resource(row, owed, logo)),
      ...institutionsOf(institutions, counts),
      owners,
    };
  }

  async create(principal: Principal, body: CreateSocietyDto): Promise<SocietyDetail> {
    const id = newId();
    const { row, owners } = await this.database
      .transaction(platformTenant(principal, id), async (tx) => {
        await this.societies.insert(tx, {
          id,
          name: body.name,
          code: body.code,
          ...profileColumns(body),
          ...insertStamp(principal.personId),
        });
        const created = await this.mustFind(tx, id);
        await this.record(tx, 'society.create', created, { after: auditView(created) });
        const added = [];
        for (const [index, person] of (body.owners ?? []).entries()) {
          added.push(
            await this.owners.addIn(tx, principal, created, person).catch((error: unknown) => {
              throw atOwner(error, index);
            }),
          );
        }
        return { row: created, owners: added };
      })
      .catch((error: unknown) => {
        throw isDuplicateOn(error, 'uq_societies_code') ? duplicateOn('code') : error;
      });
    for (const owner of owners) this.owners.welcome(owner, row);
    return {
      // A new Society has no logo yet: PLT-48 sets it once the Society exists.
      ...(await this.resource(row, OWES_NOTHING, null)),
      ...institutionsOf([], new Map()),
      owners: await this.grants.societyOwners(id),
    };
  }

  async update(principal: Principal, id: string, body: UpdateSocietyDto): Promise<SocietyResource> {
    const { row, owed, logo } = await this.database.transaction(
      platformTenant(principal, id),
      async (tx) => {
        const current = await this.lockedAt(tx, id, body.version);
        requireActive(current);
        const wanted: SocietyChanges = {
          ...(body.name === undefined ? {} : { name: body.name }),
          ...profileColumns(body),
        };
        // A request that changes nothing writes nothing: no new version, no audit entry.
        const changes = changedColumns(current, wanted) as SocietyChanges;
        const stillDue = (await this.dues.outstanding(tx, [id])).get(id) ?? OWES_NOTHING;
        const kept = await this.logoOf(tx, current);
        if (Object.keys(changes).length === 0) return { row: current, owed: stillDue, logo: kept };
        await this.societies.update(tx, id, { ...changes, ...updateStamp(principal.personId) });
        const updated = await this.mustFind(tx, id);
        await this.record(tx, 'society.update', updated, {
          before: auditView(current),
          after: auditView(updated),
        });
        return { row: updated, owed: stillDue, logo: kept };
      },
    );
    return this.resource(row, owed, logo);
  }

  /**
   * PLT-48: sets or takes off the Society's logo, a Ready file of purpose 1 of this Society (400 `INVALID_VALUE` on
   * `logoFileId` otherwise). No `version`: the logo stands apart from the profile, as a staff member's photo does
   * (STF-16), so a profile being edited at the same time is not refused for it; the version still moves on. 409
   * `INVALID_STATE` for a deactivated Society. The same logo again writes nothing. Audited `society.update`. The
   * logo it replaces is given up by the file sweep.
   */
  async setLogo(principal: Principal, id: string, body: SetLogoDto): Promise<SocietyResource> {
    const { row, owed, logo } = await this.database.transaction(
      platformTenant(principal, id),
      async (tx) => {
        const current = await this.societies.find(tx, id, true);
        if (!current) throw AppException.notFound();
        requireActive(current);
        const stillDue = (await this.dues.outstanding(tx, [id])).get(id) ?? OWES_NOTHING;
        if (current.logo_file_id === body.logoFileId) {
          return { row: current, owed: stillDue, logo: await this.logoOf(tx, current) };
        }
        if (body.logoFileId !== null) {
          await this.logos.requireLogo(
            tx,
            body.logoFileId,
            { societyId: id, institutionId: null },
            'logoFileId',
          );
        }
        await this.societies.update(tx, id, {
          logo_file_id: body.logoFileId,
          ...updateStamp(principal.personId),
        });
        const updated = await this.mustFind(tx, id);
        await this.record(tx, 'society.update', updated, {
          before: { logo_file_id: current.logo_file_id },
          after: { logo_file_id: updated.logo_file_id },
        });
        return { row: updated, owed: stillDue, logo: await this.logoOf(tx, updated) };
      },
    );
    return this.resource(row, owed, logo);
  }

  /** Deactivates; the Society's people lose access at once (see `GrantDirectory.endAccessInSociety`). */
  async deactivate(principal: Principal, id: string): Promise<{ id: string; status: 0 }> {
    await this.database.transaction(platformTenant(principal, id), async (tx) => {
      const current = await this.societies.find(tx, id, true);
      if (!current) throw AppException.notFound();
      requireActive(current);
      await this.societies.update(tx, id, { status: 0, ...updateStamp(principal.personId) });
      const ended = await this.grants.endAccessInSociety(
        tx,
        id,
        principal.personId,
        SOCIETY_DEACTIVATED,
        this.clock.now(),
      );
      await this.record(tx, 'society.deactivate', current, {
        before: { status: 1 },
        after: { status: 0, ...ended },
      });
    });
    return { id, status: 0 };
  }

  /**
   * Reactivates; the access the deactivation took comes back (see
   * `GrantDirectory.restoreAccessInSociety`). Access given up for any other reason stays gone. Refused while a deletion
   * is scheduled or running: cancel it first (PLT-63).
   */
  async reactivate(principal: Principal, id: string): Promise<{ id: string; status: 1 }> {
    await this.database.transaction(platformTenant(principal, id), async (tx) => {
      const current = await this.societies.find(tx, id, true);
      if (!current) throw AppException.notFound();
      requireDeactivated(current);
      if (current.deletion_status !== DeletionStatus.None) {
        throw AppException.conflict(ErrorCode.INVALID_STATE);
      }
      await this.societies.update(tx, id, { status: 1, ...updateStamp(principal.personId) });
      const institutions = await this.societies.institutions(tx, id);
      const grantsRestored = await this.grants.restoreAccessInSociety(
        tx,
        id,
        SOCIETY_DEACTIVATED,
        institutions.filter(({ status }) => status !== 1).map((institution) => institution.id),
      );
      await this.record(tx, 'society.reactivate', current, {
        before: { status: 0 },
        after: { status: 1, grantsRestored },
      });
    });
    return { id, status: 1 };
  }

  /** The people of each Society's active Institutions, by Society. */
  private async headCountsOf(
    tx: Tx,
    societyIds: readonly string[],
  ): Promise<Map<string, HeadCounts>> {
    const institutions = await this.societies.activeInstitutions(tx, societyIds);
    const counts = await this.institutions.headCounts(
      tx,
      institutions.map((institution) => institution.id),
    );
    return new Map(
      societyIds.map((societyId) => [
        societyId,
        totalHeadCounts(
          institutions
            .filter((institution) => institution.society_id === societyId)
            .map((institution) => counts.get(institution.id)!),
        ),
      ]),
    );
  }

  /** The row, locked, for a change that names the `version` the client read. */
  private async lockedAt(tx: Tx, id: string, version: number): Promise<SocietyRow> {
    const row = await this.societies.find(tx, id, true);
    if (!row) throw AppException.notFound();
    requireVersion(row, version);
    return row;
  }

  private async mustFind(tx: Tx, id: string): Promise<SocietyRow> {
    const row = await this.societies.find(tx, id);
    if (!row) throw AppException.notFound();
    return row;
  }

  private async resource(
    row: SocietyRow,
    owed: string,
    logo: string | null,
  ): Promise<SocietyResource> {
    return societyResource(row, await this.people.describe(authorIdsOf([row])), owed, logo);
  }

  /** The public address of the Society's logo, or `null`. */
  private async logoOf(tx: Tx, row: SocietyRow): Promise<string | null> {
    return (await this.logosOf(tx, [row])).get(row.id) ?? null;
  }

  /** The public addresses of the logos of the Societies that have one, by Society; asks nothing when none has. */
  private logosOf(tx: Tx, rows: readonly SocietyRow[]): Promise<ReadonlyMap<string, string>> {
    const withLogo = rows.filter((row) => row.logo_file_id !== null).map((row) => row.id);
    return withLogo.length === 0 ? Promise.resolve(new Map()) : this.logos.logoUrls(tx, withLogo);
  }

  /** The audit entry carries the Society's ID, so its owners see it in AUD-01 (API design 20.3). */
  private record(
    tx: Tx,
    action: string,
    society: SocietyRow,
    values: { reason?: string; before?: AuditValues; after?: AuditValues },
  ): Promise<string> {
    return this.audit.record(tx, {
      action,
      institutionId: null,
      societyId: society.id,
      entityType: 'society',
      entityId: society.id,
      ...values,
    });
  }
}
