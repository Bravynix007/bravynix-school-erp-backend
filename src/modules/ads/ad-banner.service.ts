import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { authorIdsOf } from '../../common/http/author-stamps.js';
import { changedColumns } from '../../common/http/changed-columns.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { requireVersion } from '../../common/http/require-version.js';
import { newId } from '../../common/ids/ids.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService, type AuditValues } from '../../platform/audit/index.js';
import {
  DatabaseService,
  insertStamp,
  updateStamp,
  type TenantContext,
  type Tx,
} from '../../platform/database/index.js';
import { FileDirectory, FilePurpose } from '../../platform/files/index.js';
import { PersonDirectory } from '../../platform/identity/index.js';
import { ScopeService, type InstitutionContext } from '../../platform/tenancy/index.js';
import type {
  CreateAdBannerDto,
  ListAdBannersQueryDto,
  UpdateAdBannerDto,
} from './ad-banner.dto.js';
import {
  AdBannerRepository,
  type AdBannerChanges,
  type AdBannerRow,
} from './ad-banner.repository.js';
import {
  adBannerResource,
  type AdBannerResource,
  type CarouselBanner,
} from './ad-banner.resource.js';
import {
  AdScope,
  carouselAudiences,
  checkDates,
  checkScope,
  isLive,
  mayEdit,
} from './ad-banner.rules.js';

/** The carousel shows this many banners at most (API design 10.27). */
const CAROUSEL_LIMIT = 10;

/** What the audit log keeps of a banner. */
function auditView(row: AdBannerRow): AuditValues {
  return {
    title: row.title,
    scope: row.scope,
    institutionId: row.institution_id,
    imageFileId: row.image_file_id,
    sourceImageUrl: row.source_image_url,
    linkUrl: row.link_url,
    startDate: row.start_date,
    endDate: row.end_date,
    audience: row.audience,
    displayOrder: row.display_order,
    status: row.status,
  };
}

/**
 * ADS-01 to ADS-04 (API design 9.10, PRD 7.14): the banners of the home carousel. A Society Owner makes and changes
 * every banner of their Society; an Institution Admin makes and changes the banners of their own Institutions and sees
 * the Society's. Nobody else manages banners, and the Super Admin has none: they are a school's own marketing.
 */
@Injectable()
export class AdBannerService {
  constructor(
    private readonly database: DatabaseService,
    private readonly banners: AdBannerRepository,
    private readonly scopes: ScopeService,
    private readonly people: PersonDirectory,
    private readonly audit: AuditService,
    private readonly files: FileDirectory,
    private readonly clock: Clock,
  ) {}

  /** ADS-01: every active banner in the caller's scope, in the order shown; naming an Institution narrows it to it and the Society's. */
  async list(
    principal: Principal,
    query: ListAdBannersQueryDto,
  ): Promise<ApiResult<AdBannerResource[]>> {
    const scope = await this.scopes.forPrincipal(principal);
    if (scope.societyId === null) throw AppException.forbidden();
    const tenant = query.institutionId
      ? (await this.scopes.requireInstitution(principal, query.institutionId)).tenant
      : scope.tenant;
    const { rows, images } = await this.database.transaction(tenant, async (tx) => {
      const found = await this.banners.list(tx, query.institutionId);
      return { rows: found, images: await this.imagesOf(tx, found) };
    });
    const people = await this.people.describe(authorIdsOf(rows));
    const today = this.clock.todayIst();
    return ApiResult.list(
      rows.map((row) => adBannerResource(row, principal.roleCode, today, people, images)),
      null,
    );
  }

  /**
   * HOME-01 (API design 10.27): the banners in the carousel for the caller in one Institution: the Society's and the
   * Institution's, inside their dates, for the audience of the caller's role, in the order shown. A banner whose picture
   * is gone is left out. The context is the one the caller already holds for the Institution, or for a parent's child.
   */
  async carousel(principal: Principal, context: InstitutionContext): Promise<CarouselBanner[]> {
    const today = this.clock.todayIst();
    const audiences = carouselAudiences(principal.roleCode);
    const { rows, images } = await this.database.transaction(context.tenant, async (tx) => {
      const found = (await this.banners.list(tx, context.institutionId)).filter(
        (row) => isLive(row, today) && audiences.includes(row.audience),
      );
      return { rows: found, images: await this.imagesOf(tx, found) };
    });
    return rows
      .flatMap((row) => {
        const url = images.get(row.image_file_id);
        return url
          ? [
              {
                id: row.id,
                title: row.title,
                image: { id: row.image_file_id, url },
                linkUrl: row.link_url,
              },
            ]
          : [];
      })
      .slice(0, CAROUSEL_LIMIT);
  }

  /**
   * ADS-02: an Owner makes either scope; an Admin only an Institution banner of an Institution they administer (403
   * `SCOPE_NOT_ALLOWED` for the Society's). The picture is a Ready banner picture the caller uploaded or imported.
   */
  async create(principal: Principal, body: CreateAdBannerDto): Promise<AdBannerResource> {
    checkScope(body.scope, body.institutionId);
    checkDates(body.startDate, body.endDate);
    if (body.scope === AdScope.Society && principal.roleCode !== RoleCode.SocietyOwner) {
      throw AppException.forbidden(ErrorCode.SCOPE_NOT_ALLOWED);
    }
    const { tenant, societyId } = await this.homeOf(principal, body.institutionId ?? undefined);
    const created = await this.database.transaction(tenant, async (tx) => {
      await this.requireImage(tx, principal, body.imageFileId, body.institutionId ?? null);
      const row = await this.banners.insert(tx, {
        id: newId(),
        society_id: societyId,
        scope: body.scope,
        institution_id: body.institutionId ?? null,
        title: body.title,
        image_file_id: body.imageFileId,
        source_image_url: body.sourceImageUrl ?? null,
        link_url: body.linkUrl ?? null,
        start_date: body.startDate,
        end_date: body.endDate,
        audience: body.audience ?? 1,
        display_order: body.displayOrder ?? 0,
        ...insertStamp(principal.personId),
      });
      await this.record(tx, 'ad_banner.created', row, { after: auditView(row) });
      return { row, images: await this.imagesOf(tx, [row]) };
    });
    return this.resource(principal, created.row, created.images);
  }

  /**
   * ADS-03: `version` first, then who may change it (403 `SCOPE_NOT_ALLOWED` for an Admin and a Society banner). A field
   * left out stays; a request that changes nothing writes nothing.
   */
  async update(
    principal: Principal,
    id: string,
    body: UpdateAdBannerDto,
  ): Promise<AdBannerResource> {
    const { tenant } = await this.societyOf(principal);
    const result = await this.database.transaction(tenant, async (tx) => {
      const current = await this.lockedForChange(tx, id, principal, body.version);
      checkDates(body.startDate ?? current.start_date, body.endDate ?? current.end_date);
      const wanted: AdBannerChanges = {
        title: body.title,
        image_file_id: body.imageFileId,
        source_image_url: body.sourceImageUrl,
        link_url: body.linkUrl,
        start_date: body.startDate,
        end_date: body.endDate,
        audience: body.audience,
        display_order: body.displayOrder,
      };
      const changes = changedColumns(current, wanted);
      if (Object.keys(changes).length === 0) {
        return { row: current, images: await this.imagesOf(tx, [current]) };
      }
      if (body.imageFileId !== undefined && body.imageFileId !== current.image_file_id) {
        await this.requireImage(tx, principal, body.imageFileId, current.institution_id);
      }
      const updated = await this.banners.update(tx, id, {
        ...changes,
        ...updateStamp(principal.personId),
      });
      await this.record(tx, 'ad_banner.updated', updated, {
        before: auditView(current),
        after: auditView(updated),
      });
      return { row: updated, images: await this.imagesOf(tx, [updated]) };
    });
    return this.resource(principal, result.row, result.images);
  }

  /** ADS-04: deactivates; nothing is deleted. 404 when already deactivated. */
  async deactivate(principal: Principal, id: string): Promise<{ id: string; status: 0 }> {
    const { tenant } = await this.societyOf(principal);
    await this.database.transaction(tenant, async (tx) => {
      const current = await this.lockedForChange(tx, id, principal);
      const updated = await this.banners.update(tx, id, {
        status: 0,
        ...updateStamp(principal.personId),
      });
      await this.record(tx, 'ad_banner.deactivated', updated, {
        before: auditView(current),
        after: auditView(updated),
      });
    });
    return { id, status: 0 };
  }

  /** The Society the banner is made in, and the tenant: narrowed to the Institution when it has one (404 if not theirs). */
  private async homeOf(
    principal: Principal,
    institutionId: string | undefined,
  ): Promise<{ tenant: TenantContext; societyId: string }> {
    if (institutionId !== undefined) {
      const context = await this.scopes.requireInstitution(principal, institutionId);
      return { tenant: context.tenant, societyId: context.societyId };
    }
    return this.societyOf(principal);
  }

  private async societyOf(
    principal: Principal,
  ): Promise<{ tenant: TenantContext; societyId: string }> {
    const scope = await this.scopes.forPrincipal(principal);
    if (scope.societyId === null) throw AppException.forbidden();
    return { tenant: scope.tenant, societyId: scope.societyId };
  }

  /** The active banner, locked when it is about to change; 404 when another Society's or out of scope (the database hides it), gone or deactivated. */
  private async activeRow(tx: Tx, id: string, lock = false): Promise<AdBannerRow> {
    const row = await this.banners.find(tx, id, lock);
    if (!row || row.status === 0) throw AppException.notFound();
    return row;
  }

  /**
   * The banner an ADS-03 or ADS-04 changes, once the caller may: the `version` (when sent) first, then who may change it.
   * It is read before it is locked, because a lock needs the right to update and an Admin who may not would otherwise
   * be told 404 for a Society banner they can see; what is locked is checked again.
   */
  private async lockedForChange(
    tx: Tx,
    id: string,
    principal: Principal,
    version?: number,
  ): Promise<AdBannerRow> {
    const check = (row: AdBannerRow) => {
      if (version !== undefined) requireVersion(row, version);
      if (!mayEdit(principal.roleCode, row.scope)) {
        throw AppException.forbidden(ErrorCode.SCOPE_NOT_ALLOWED);
      }
    };
    check(await this.activeRow(tx, id));
    const row = await this.activeRow(tx, id, true);
    check(row);
    return row;
  }

  /**
   * A new picture must be a Ready banner picture the caller uploaded or imported (404 when it is not theirs to see, 400
   * `INVALID_VALUE` for another kind of file, 422 `FILE_NOT_READY`). An Institution's banner takes one for that
   * Institution; the Society's takes one of any Institution the caller reached.
   */
  private requireImage(
    tx: Tx,
    principal: Principal,
    fileId: string,
    institutionId: string | null,
  ): Promise<void> {
    return this.files.requireUploaded(
      tx,
      fileId,
      { purpose: FilePurpose.AdBanner, institutionId, uploadedBy: principal.personId },
      'imageFileId',
    );
  }

  private imagesOf(tx: Tx, rows: readonly AdBannerRow[]): Promise<Map<string, string>> {
    return this.files.publicUrls(
      tx,
      rows.map((row) => row.image_file_id),
    );
  }

  private async resource(
    principal: Principal,
    row: AdBannerRow,
    images: ReadonlyMap<string, string>,
  ): Promise<AdBannerResource> {
    return adBannerResource(
      row,
      principal.roleCode,
      this.clock.todayIst(),
      await this.people.describe(authorIdsOf([row])),
      images,
    );
  }

  /** The entry carries the banner's Institution when it has one (API design 20.3). */
  private record(
    tx: Tx,
    action: string,
    banner: AdBannerRow,
    values: { before?: AuditValues; after?: AuditValues },
  ): Promise<string> {
    return this.audit.record(tx, {
      action,
      institutionId: banner.institution_id,
      societyId: banner.society_id,
      entityType: 'ad_banner',
      entityId: banner.id,
      ...values,
    });
  }
}
