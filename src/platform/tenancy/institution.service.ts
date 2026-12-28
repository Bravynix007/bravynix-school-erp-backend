import { HttpStatus, Injectable } from '@nestjs/common';
import { changedColumns } from '../../common/http/changed-columns.js';
import { requireVersion } from '../../common/http/require-version.js';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { authorIdsOf } from '../../common/http/author-stamps.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { fieldError } from '../../common/validation/field-error.js';
import { newId } from '../../common/ids/ids.js';
import { pageMeta, pageOffset, parseSort } from '../../common/pagination/pagination.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService, type AuditValues } from '../audit/index.js';
import {
  DatabaseService,
  duplicateOn,
  insertStamp,
  isDuplicateOn,
  isViolationOf,
  PgErrorCode,
  platformTenant,
  updateStamp,
  type TenantContext,
  type Tx,
} from '../database/index.js';
import { GrantDirectory, PersonDirectory } from '../identity/index.js';
import { MasterReferences, type ClassCategoryRef } from '../masters/index.js';
import {
  INSTITUTION_SORT_FIELDS,
  type CreateInstitutionDto,
  type ListInstitutionsQueryDto,
  type UpdateInstitutionDto,
} from './institution.dto.js';
import {
  InstitutionRepository,
  type InstitutionChanges,
  type InstitutionRow,
} from './institution.repository.js';
import {
  institutionDetail,
  institutionOption,
  institutionSummary,
  platformInstitution,
  type InstitutionDetail,
  type InstitutionOption,
  type InstitutionSummary,
  type PlatformInstitution,
} from './institution.resource.js';
import { LogoFiles } from './logo-files.js';
import type { SetLogoDto } from './logo.dto.js';
import { addressColumns, contactColumns, placeColumns } from './profile-columns.js';
import { requireActive } from './record-rules.js';
import { ScopeService } from './scope.service.js';
import { SocietyRepository } from './society.repository.js';

/** Why the Admin grants of a deactivated Institution were revoked. */
export const INSTITUTION_DEACTIVATED = 'institution_deactivated';

type Profile = Partial<Omit<CreateInstitutionDto, 'societyId' | 'name' | 'code'>>;

/** The columns a request's profile fields set. An omitted field is left out; `null` clears it. */
function profileColumns(profile: Profile): InstitutionChanges {
  const columns: InstitutionChanges = { ...contactColumns(profile) };
  if (profile.place !== undefined) columns.place = profile.place;
  if (profile.boardCode !== undefined) columns.board_code = profile.boardCode;
  if (profile.affiliationNumber !== undefined)
    columns.affiliation_number = profile.affiliationNumber;
  if (profile.gstin !== undefined) columns.gstin = profile.gstin;
  if (profile.telephone !== undefined) columns.telephone = profile.telephone;
  if (profile.address !== undefined) {
    Object.assign(columns, addressColumns(profile.address), placeColumns(profile.address));
  }
  if (profile.location !== undefined) {
    // numeric(9,6) is kept as an exact decimal string.
    columns.latitude = profile.location?.latitude.toFixed(6) ?? null;
    columns.longitude = profile.location?.longitude.toFixed(6) ?? null;
  }
  return columns;
}

/** One row of `institution_class_categories`. */
function offering(societyId: string, institutionId: string, categoryId: string, by: string) {
  return {
    society_id: societyId,
    institution_id: institutionId,
    class_category_id: categoryId,
    created_by: by,
  };
}

/** What a list of class categories asked for adds and takes away; no list asked for changes nothing. */
function diffOffered(
  before: readonly ClassCategoryRef[],
  wanted: readonly string[] | undefined,
): { added: string[]; removed: string[] } {
  if (wanted === undefined) return { added: [], removed: [] };
  const had = new Set(before.map((category) => category.id));
  const wants = new Set(wanted);
  return {
    added: wanted.filter((id) => !had.has(id)),
    removed: [...had].filter((id) => !wants.has(id)),
  };
}

/**
 * Unticking a category that a class (active or deactivated) is in is refused by the database, which keeps the
 * rule even when classes are added at the same time: 409 `CATEGORY_IN_USE`, naming the field.
 */
function translateOfferError(error: unknown): unknown {
  if (isViolationOf(error, PgErrorCode.foreignKeyViolation, 'fk_classes_offered_category')) {
    return new AppException(HttpStatus.CONFLICT, ErrorCode.CATEGORY_IN_USE, {
      errors: [fieldError('classesOffered', ErrorCode.CATEGORY_IN_USE)],
    });
  }
  return error;
}

/** What the audit log keeps of an Institution: its own fields and the class categories it offers. */
function auditView(row: InstitutionRow, classesOffered: readonly ClassCategoryRef[]): AuditValues {
  return {
    name: row.name,
    code: row.code,
    place: row.place,
    board_code: row.board_code,
    affiliation_number: row.affiliation_number,
    gstin: row.gstin,
    email: row.email,
    country_code: row.country_code,
    phone_number: row.phone_number,
    telephone: row.telephone,
    address_line_1: row.address_line_1,
    address_line_2: row.address_line_2,
    pincode: row.pincode,
    country_id: row.country_id,
    state_id: row.state_id,
    city_id: row.city_id,
    classes_offered: classesOffered.map((category) => category.id),
    latitude: row.latitude,
    longitude: row.longitude,
    logo_file_id: row.logo_file_id,
    status: row.status,
  };
}

/**
 * INS-01 to INS-05 and PLT-19 (API design 10.4c). A Society Owner adds and
 * changes the Institutions of their own Society; Super Admin only looks across
 * Societies (PLT-19). Every change runs in one transaction with its audit
 * entry, and the row is locked for the check of `version` and state.
 */
@Injectable()
export class InstitutionService {
  constructor(
    private readonly database: DatabaseService,
    private readonly institutions: InstitutionRepository,
    private readonly societies: SocietyRepository,
    private readonly masters: MasterReferences,
    private readonly scope: ScopeService,
    private readonly people: PersonDirectory,
    private readonly grants: GrantDirectory,
    private readonly logos: LogoFiles,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** INS-01: the active Institutions the caller reaches, by name. */
  async options(principal: Principal): Promise<ApiResult<InstitutionOption[]>> {
    const scope = await this.scope.forPrincipal(principal);
    const { rows, logos } =
      scope.societyId === null
        ? { rows: [], logos: new Map<string, string>() }
        : await this.database.transaction(scope.tenant, async (tx) => {
            const found = await this.institutions.activeAmong(
              tx,
              scope.societyId!,
              scope.tenant.institutionIds ?? [],
            );
            return { rows: found, logos: await this.logosOf(tx, found) };
          });
    const people = await this.people.describe(authorIdsOf(rows));
    return ApiResult.list(
      rows.map((row) => institutionOption(row, people, logos.get(row.id) ?? null)),
      null,
    );
  }

  /** PLT-19. */
  async list(
    principal: Principal,
    query: ListInstitutionsQueryDto,
  ): Promise<ApiResult<InstitutionSummary[]>> {
    const sort = parseSort(query.sort, INSTITUTION_SORT_FIELDS, [
      { field: 'name', direction: 'asc' },
    ]);
    const { rows, total, logos, counts } = await this.database.transaction(
      platformTenant(principal),
      async (tx) => {
        const page = await this.institutions.page(
          tx,
          {
            q: query.q,
            societyId: query.societyId,
            statuses: query.status,
            blocked: query.blocked,
          },
          sort,
          query.limit,
          pageOffset(query.page, query.limit),
        );
        return {
          ...page,
          logos: await this.logosOf(tx, page.rows),
          counts: await this.institutions.headCounts(
            tx,
            page.rows.map((row) => row.id),
          ),
        };
      },
    );
    const people = await this.people.describe(authorIdsOf(rows));
    return ApiResult.list(
      rows.map((row) =>
        institutionSummary(row, people, logos.get(row.id) ?? null, counts.get(row.id)!),
      ),
      pageMeta(query.page, query.limit, total),
    );
  }

  /** PLT-45: one Institution of any Society, with its Society's name and its blocked sections. */
  async platformGet(principal: Principal, id: string): Promise<PlatformInstitution> {
    const { row, counts } = await this.database.transaction(
      platformTenant(principal),
      async (tx) => {
        const found = await this.institutions.findWithBlocks(tx, id);
        if (!found) throw AppException.notFound();
        return { row: found, counts: await this.institutions.headCounts(tx, [found.id]) };
      },
    );
    // The classes offered are kept per Institution, so they are read inside that Institution's scope.
    const { offered, logo } = await this.database.transaction(
      platformTenant(principal, row.society_id, [id]),
      async (tx) => ({ offered: await this.offered(tx, id), logo: await this.logoOf(tx, row) }),
    );
    return platformInstitution(
      row,
      await this.people.describe(authorIdsOf([row])),
      offered,
      logo,
      counts.get(row.id)!,
    );
  }

  /** INS-03: inside the caller's scope only; an Institution whose staff are blocked answers 423 to its staff. */
  async get(principal: Principal, id: string): Promise<InstitutionDetail> {
    const { tenant } = await this.scope.requireInstitution(principal, id);
    const { row, offered, logo } = await this.database.transaction(tenant, async (tx) => {
      const found = await this.mustFind(tx, id);
      return {
        row: found,
        offered: await this.offered(tx, id),
        logo: await this.logoOf(tx, found),
      };
    });
    return this.detail(row, offered, logo);
  }

  async create(principal: Principal, body: CreateInstitutionDto): Promise<InstitutionDetail> {
    const societyId = principal.societyId;
    if (societyId === null) throw AppException.forbidden();
    const id = newId();
    const tenant: TenantContext = {
      personId: principal.personId,
      roleCode: principal.roleCode,
      societyId,
      institutionIds: [id],
    };
    const { row, offered } = await this.database
      .transaction(tenant, async (tx) => {
        const society = await this.societies.find(tx, societyId);
        if (!society) throw AppException.notFound();
        requireActive(society);
        const classesOffered = body.classesOffered ?? [];
        await this.masters.requirePlace(tx, body.address, 'address');
        await this.requireCategories(tx, classesOffered, classesOffered);
        await this.institutions.insert(tx, {
          id,
          society_id: societyId,
          name: body.name,
          code: body.code,
          ...profileColumns(body),
          ...addressColumns(body.address),
          ...insertStamp(principal.personId),
        });
        await this.institutions.offer(
          tx,
          classesOffered.map((categoryId) =>
            offering(societyId, id, categoryId, principal.personId),
          ),
        );
        const created = await this.mustFind(tx, id);
        const categories = await this.offered(tx, id);
        await this.record(tx, 'institution.create', created, {
          after: auditView(created, categories),
        });
        return { row: created, offered: categories };
      })
      .catch((error: unknown) => {
        throw isDuplicateOn(error, 'uq_institutions_society_code') ? duplicateOn('code') : error;
      });
    // A new Institution has no logo yet: INS-11 sets it once the Institution exists.
    return this.detail(row, offered, null);
  }

  async update(
    principal: Principal,
    id: string,
    body: UpdateInstitutionDto,
  ): Promise<InstitutionDetail> {
    const { tenant } = await this.scope.requireInstitution(principal, id);
    const { row, offered, logo } = await this.database
      .transaction(tenant, async (tx) => {
        const current = await this.lockedAt(tx, id, body.version);
        requireActive(current);
        const before = await this.offered(tx, id);
        // The profile edit leaves the logo alone (INS-11 sets it).
        const kept = await this.logoOf(tx, current);
        const wanted: InstitutionChanges = {
          ...(body.name === undefined ? {} : { name: body.name }),
          ...profileColumns(body),
        };
        // A request that changes nothing writes nothing: no new version, no audit entry.
        const changes = changedColumns(current, wanted) as InstitutionChanges;
        // A place already on the Institution stays even if its entry has been hidden since; only a new link is checked.
        if (
          body.address !== undefined &&
          ('country_id' in changes || 'state_id' in changes || 'city_id' in changes)
        ) {
          await this.masters.requirePlace(tx, body.address, 'address', {
            countryId: current.country_id,
            stateId: current.state_id,
            cityId: current.city_id,
          });
        }
        const { added, removed } = diffOffered(before, body.classesOffered);
        await this.requireCategories(tx, body.classesOffered ?? [], added);
        if (Object.keys(changes).length === 0 && added.length === 0 && removed.length === 0) {
          return { row: current, offered: before, logo: kept };
        }
        // The classes offered belong to the resource, so changing only them is a new version too.
        await this.institutions.update(tx, id, { ...changes, ...updateStamp(principal.personId) });
        await this.institutions.withdraw(tx, id, removed);
        await this.institutions.offer(
          tx,
          added.map((categoryId) =>
            offering(current.society_id, id, categoryId, principal.personId),
          ),
        );
        const updated = await this.mustFind(tx, id);
        const after = await this.offered(tx, id);
        await this.record(tx, 'institution.update', updated, {
          before: auditView(current, before),
          after: auditView(updated, after),
        });
        return { row: updated, offered: after, logo: kept };
      })
      .catch((error: unknown) => {
        throw translateOfferError(error);
      });
    return this.detail(row, offered, logo);
  }

  /**
   * INS-11: sets or takes off the Institution's logo, a Ready file of purpose 2 of this Institution (400
   * `INVALID_VALUE` on `logoFileId` otherwise). The Owner and the Institution's Admins may, as both may upload one (API
   * design 15.2). No `version`: the logo stands apart from the profile, as a staff member's photo does (STF-16), so an
   * Owner editing the profile meanwhile is not refused for it; the version still moves on. The same logo again writes
   * nothing. Audited `institution.update`. The logo it replaces is given up by the file sweep.
   */
  async setLogo(principal: Principal, id: string, body: SetLogoDto): Promise<InstitutionDetail> {
    const { tenant } = await this.scope.requireInstitution(principal, id);
    const { row, offered, logo } = await this.database.transaction(tenant, async (tx) => {
      const current = await this.institutions.find(tx, id, true);
      if (!current) throw AppException.notFound();
      requireActive(current);
      const categories = await this.offered(tx, id);
      if (current.logo_file_id === body.logoFileId) {
        return { row: current, offered: categories, logo: await this.logoOf(tx, current) };
      }
      if (body.logoFileId !== null) {
        await this.logos.requireLogo(
          tx,
          body.logoFileId,
          { societyId: current.society_id, institutionId: id },
          'logoFileId',
        );
      }
      await this.institutions.update(tx, id, {
        logo_file_id: body.logoFileId,
        ...updateStamp(principal.personId),
      });
      const updated = await this.mustFind(tx, id);
      await this.record(tx, 'institution.update', updated, {
        before: { logo_file_id: current.logo_file_id },
        after: { logo_file_id: updated.logo_file_id },
      });
      return { row: updated, offered: categories, logo: await this.logoOf(tx, updated) };
    });
    return this.detail(row, offered, logo);
  }

  /** Deactivates; the Admin grants for it end, so an Admin with no other Institution loses the role. */
  async deactivate(principal: Principal, id: string): Promise<{ id: string; status: 0 }> {
    const { tenant } = await this.scope.requireInstitution(principal, id);
    await this.database.transaction(tenant, async (tx) => {
      const current = await this.institutions.find(tx, id, true);
      if (!current) throw AppException.notFound();
      requireActive(current);
      await this.institutions.update(tx, id, { status: 0, ...updateStamp(principal.personId) });
      const grantsRevoked = await this.grants.endAdminAccessInInstitution(
        tx,
        id,
        principal.personId,
        INSTITUTION_DEACTIVATED,
        this.clock.now(),
      );
      await this.record(tx, 'institution.deactivate', current, {
        before: { status: 1 },
        after: { status: 0, grantsRevoked },
      });
    });
    return { id, status: 0 };
  }

  /** The row, locked, for a change that names the `version` the client read. */
  private async lockedAt(tx: Tx, id: string, version: number): Promise<InstitutionRow> {
    const row = await this.institutions.find(tx, id, true);
    if (!row) throw AppException.notFound();
    requireVersion(row, version);
    return row;
  }

  private async mustFind(tx: Tx, id: string): Promise<InstitutionRow> {
    const row = await this.institutions.find(tx, id);
    if (!row) throw AppException.notFound();
    return row;
  }

  private async detail(
    row: InstitutionRow,
    offered: ClassCategoryRef[],
    logo: string | null,
  ): Promise<InstitutionDetail> {
    return institutionDetail(row, await this.people.describe(authorIdsOf([row])), offered, logo);
  }

  /** The public address of the Institution's logo, or `null`. */
  private async logoOf(tx: Tx, row: InstitutionRow): Promise<string | null> {
    return (await this.logosOf(tx, [row])).get(row.id) ?? null;
  }

  /** The public address of the logo of each Institution that has one, by ID. */
  private logosOf(tx: Tx, rows: readonly InstitutionRow[]): Promise<ReadonlyMap<string, string>> {
    const withLogo = rows.filter((row) => row.logo_file_id !== null).map((row) => row.id);
    return withLogo.length === 0 ? Promise.resolve(new Map()) : this.logos.logoUrls(tx, withLogo);
  }

  /** The class categories the Institution offers, with their names, in the order of the master list. */
  private async offered(tx: Tx, institutionId: string): Promise<ClassCategoryRef[]> {
    return this.masters.classCategories(tx, await this.institutions.offeredIds(tx, institutionId));
  }

  /**
   * A category a request adds exists (404) and is shown (422 `REFERENCE_INACTIVE`). The field is the position in
   * the request's own list (`classesOffered[1]`), and a category the Institution already offers is not checked
   * again: it may stay after it is hidden.
   */
  private requireCategories(
    tx: Tx,
    requested: readonly string[],
    added: readonly string[],
  ): Promise<void> {
    return this.masters.requireAllShown(
      tx,
      'class_categories',
      requested
        .map((id, i) => ({ id, field: `classesOffered[${i}]` }))
        .filter((entry) => added.includes(entry.id)),
    );
  }

  /** The audit entry carries the Society's and the Institution's IDs, so the Society's owners see it (API design 20.3). */
  private record(
    tx: Tx,
    action: string,
    institution: InstitutionRow,
    values: { reason?: string; before?: AuditValues; after?: AuditValues },
  ): Promise<string> {
    return this.audit.record(tx, {
      action,
      institutionId: institution.id,
      societyId: institution.society_id,
      entityType: 'institution',
      entityId: institution.id,
      ...values,
    });
  }
}
