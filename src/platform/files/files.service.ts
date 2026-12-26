import { createHash } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import { fieldError } from '../../common/validation/field-error.js';
import { RoleCode } from '../../common/auth/roles.js';
import { newId } from '../../common/ids/ids.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService } from '../audit/index.js';
import { DatabaseService, type TenantContext } from '../database/index.js';
import { ScopeService, SocietyDeletionRecords } from '../tenancy/index.js';
import { FileReaders } from './file-readers.js';
import { matchesDeclaredType } from './file-signature.js';
import {
  MAX_FILE_BYTES,
  PRIVATE_BUCKET,
  PUBLIC_BUCKET,
  PURPOSES,
  TICKET_SECONDS,
  FilePurpose,
  keepUntil,
} from './file-purposes.js';
import type { ImportFromUrlDto, RequestUploadDto } from './files.dto.js';
import { ImageFetcher } from './image-fetcher.js';
import { ImportLimiter } from './import-limiter.js';
import { UrlFetchFailed, UrlNotAllowed } from './url-fence.js';
import { FilesRepository, isDue, type FileRow } from './files.repository.js';
import { fileResource, type FileResource } from './files.resource.js';
import {
  ObjectStorage,
  PUBLIC_KEY_PREFIX,
  type DownloadTicket,
  type UploadTicket,
} from './object-storage.js';

/** The part of a key that stands for the Institution, in a file of the whole Society (DDD 16.1). */
const SOCIETY_KEY_PART = '_society';

/** The Society, and the Institution unless the file is the Society's own, that an upload is for. */
interface UploadTarget {
  societyId: string;
  institutionId: string | null;
  tenant: TenantContext;
}

/** A file never confirmed is swept away after this long (DDD 16.3). */
const PENDING_HOURS = 24;

/** What the client needs to send the file (API design 15.1 step 1). */
export interface UploadGrant {
  fileId: string;
  upload: UploadTicket;
  maxBytes: number;
}

/** The name as a plain file name: no path, no control or invisible characters, at most 255; null when nothing is left. */
function plainName(name: string): string | null {
  const base = name.split(/[\\/]/).pop() ?? '';
  return (
    base
      .replace(/[\p{Cc}\p{Cf}]/gu, '')
      .trim()
      .slice(0, 255) || null
  );
}

/**
 * FIL-01 to FIL-03 (API design 15): files never pass through the API. A client asks for an upload ticket, sends the
 * file to the store, then confirms; the server reads what arrived, checks its size and first bytes, and only then
 * calls it Ready. Other modules take a Ready file of the right purpose by its ID.
 */
@Injectable()
export class FilesService {
  constructor(
    private readonly database: DatabaseService,
    private readonly files: FilesRepository,
    private readonly storage: ObjectStorage,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly readers: FileReaders,
    private readonly fetcher: ImageFetcher,
    private readonly importLimit: ImportLimiter,
    private readonly deletions: SocietyDeletionRecords,
  ) {}

  /**
   * FIL-01: 413 over 5 MB, 415 for a type the purpose does not take, 403 for a role the purpose does not allow. A file is
   * for an Institution in scope; a Society's logo is for the Society that Super Admin names (404 for one that is not
   * there or not active), and the proof of a platform payment for any Institution Super Admin names (404 for one that
   * is not there, 409 `INVALID_STATE` once its Society's data is being deleted).
   */
  async requestUpload(principal: Principal, body: RequestUploadDto): Promise<UploadGrant> {
    const rule = PURPOSES[body.purpose as FilePurpose];
    if (principal.roleCode === null || !rule.uploadRoles.includes(principal.roleCode)) {
      throw AppException.forbidden();
    }
    const context = await this.uploadTarget(principal, body);
    if (body.sizeBytes > MAX_FILE_BYTES) {
      throw new AppException(HttpStatus.PAYLOAD_TOO_LARGE, ErrorCode.FILE_TOO_LARGE);
    }
    if (!rule.contentTypes.includes(body.contentType)) {
      throw new AppException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, ErrorCode.FILE_TYPE_NOT_ALLOWED);
    }
    const now = this.clock.now();
    // A public file sits under `public/`, which is how the store tells it from the private ones.
    // A Society's own file has no Institution in its key (DDD 16.1: `{society}/{institution or _society}/...`).
    const key = `${rule.isPublic ? PUBLIC_KEY_PREFIX : ''}${context.societyId}/${context.institutionId ?? SOCIETY_KEY_PART}/${body.purpose}/${newId()}`;
    const file = await this.database.transaction(context.tenant, async (tx) => {
      // A Society whose purge has begun takes no new proof: its files are being removed.
      if (
        body.purpose === FilePurpose.PlatformPaymentProof &&
        !(await this.deletions.holdBeforePurge(tx, context.societyId))
      ) {
        throw AppException.conflict(ErrorCode.INVALID_STATE);
      }
      return this.files.insert(tx, {
        id: newId(),
        created_by: principal.personId,
        society_id: context.societyId,
        institution_id: context.institutionId,
        storage_bucket: rule.isPublic ? PUBLIC_BUCKET : PRIVATE_BUCKET,
        object_key: key,
        purpose: body.purpose,
        content_type: body.contentType,
        size_bytes: body.sizeBytes,
        original_filename: rule.keepsName ? plainName(body.fileName) : null,
        delete_after: new Date(now.getTime() + PENDING_HOURS * 3_600_000),
      });
    });
    const upload = await this.storage.createUpload({
      key,
      contentType: body.contentType,
      sizeBytes: body.sizeBytes,
      maxBytes: MAX_FILE_BYTES,
      expiresAt: new Date(now.getTime() + TICKET_SECONDS * 1000),
    });
    return { fileId: file.id, upload, maxBytes: MAX_FILE_BYTES };
  }

  /**
   * FIL-04: copies the picture behind a URL into the public store as a Ready banner image (purpose 11), so a child's
   * phone never loads a picture from someone else's server (DDD 9.8). Only an Owner or Admin of the Institution (404 for
   * one they do not reach). The address is fenced (API design 18.4): 422 `URL_NOT_ALLOWED` or `URL_FETCH_FAILED`, never
   * saying which check failed; 429 `RATE_LIMITED` after 5 tries a minute.
   */
  async importFromUrl(principal: Principal, body: ImportFromUrlDto): Promise<FileResource> {
    if (!isAdmin(principal)) throw AppException.forbidden();
    const context = await this.scope.requireInstitution(principal, body.institutionId);
    this.importLimit.check(principal.personId);
    let image;
    try {
      image = await this.fetcher.fetch(body.url);
    } catch (error) {
      if (error instanceof UrlNotAllowed) {
        throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.URL_NOT_ALLOWED);
      }
      if (error instanceof UrlFetchFailed) {
        throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.URL_FETCH_FAILED);
      }
      throw error;
    }
    const key = `${PUBLIC_KEY_PREFIX}${context.societyId}/${context.institutionId}/${String(FilePurpose.AdBanner)}/${newId()}`;
    await this.storage.store(key, image.bytes, image.contentType);
    const now = this.clock.now();
    try {
      const row = await this.database.transaction(context.tenant, (tx) =>
        this.files.insert(tx, {
          id: newId(),
          created_by: principal.personId,
          society_id: context.societyId,
          institution_id: context.institutionId,
          storage_bucket: PUBLIC_BUCKET,
          object_key: key,
          purpose: FilePurpose.AdBanner,
          content_type: image.contentType,
          size_bytes: image.bytes.length,
          original_filename: null,
          checksum_sha256: createHash('sha256').update(image.bytes).digest(),
          file_status: 2,
          confirmed_at: now,
        }),
      );
      return fileResource(row, this.publicUrlOf(row));
    } catch (error) {
      await this.storage.remove(key);
      throw error;
    }
  }

  /**
   * FIL-02: only the uploader confirms, and a file that is not theirs, or is gone, is 404. 422 `UPLOAD_NOT_FOUND`
   * when nothing arrived yet (the file stays Pending, so the client can send it and confirm again); 422
   * `FILE_CHECK_FAILED` when what arrived is not the declared size or type, in which case it is discarded; 409
   * `ALREADY_CONFIRMED` for a second confirm.
   */
  async confirm(principal: Principal, fileId: string): Promise<FileResource> {
    const { tenant } = await this.scope.forPrincipal(principal);
    const file = await this.database.transaction(tenant, (tx) => this.files.find(tx, fileId));
    // 3 Rejected and 4 Deleted files no longer exist as far as a client can tell, and nor does a file whose time to be
    // deleted has come: the worker removes its object at its next sweep (DDD 16.4).
    if (
      !file ||
      file.created_by !== principal.personId ||
      file.file_status > 2 ||
      isDue(file, this.clock.now())
    ) {
      throw AppException.notFound();
    }
    if (file.file_status === 2) throw alreadyConfirmed();

    const bytes = await this.storage.read(file.object_key);
    if (!bytes) throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.UPLOAD_NOT_FOUND);
    const sound = bytes.length === file.size_bytes && matchesDeclaredType(bytes, file.content_type);
    const now = this.clock.now();
    if (!sound) {
      await this.storage.remove(file.object_key);
      await this.database.transaction(tenant, (tx) =>
        this.files.settlePending(tx, fileId, { file_status: 3, deleted_at: now }),
      );
      throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.FILE_CHECK_FAILED);
    }
    const ready = await this.database.transaction(tenant, (tx) =>
      this.files.settlePending(tx, fileId, {
        file_status: 2,
        confirmed_at: now,
        checksum_sha256: createHash('sha256').update(bytes).digest(),
        delete_after: keepUntil(file.purpose as FilePurpose, now),
      }),
    );
    if (!ready) throw alreadyConfirmed();
    return fileResource(ready, this.publicUrlOf(ready));
  }

  /**
   * FIL-03: a five-minute link to a Ready file. Society Owners and Institution Admins get it for the Institutions
   * they reach (row-level security narrows them); a teacher gets it only where the module that owns the purpose says so
   * (`FileReaders`: their own photo and staff documents, the photos of the students they teach); a parent only for the photo or a document of a child they guard
   * (`FileReaders.parentTenant` names the child, and row-level security shows that child's files and no others). Any
   * other file, any file that is not Ready and a full Institution export (PLT-52 hands out its link) are 404. The links of purposes that hold documents are written to the
   * audit log before the link is made.
   */
  async download(principal: Principal, fileId: string): Promise<DownloadTicket> {
    const parent = principal.roleCode === RoleCode.StudentParent;
    const tenant = parent
      ? await this.readers.parentTenant(principal, fileId)
      : (await this.scope.forPrincipal(principal)).tenant;
    const file = await this.database.transaction(tenant, async (tx) => {
      const found = await this.files.find(tx, fileId);
      // A purpose nobody registered has no rule that lets anyone fetch it.
      const rule = found && PURPOSES[found.purpose as FilePurpose];
      // An export's link comes from PLT-52 alone (Super Admin), never from here.
      if (!found || !rule || !rule.openedByFil03 || found.file_status !== 2) {
        throw AppException.notFound();
      }
      if (
        !parent &&
        !isAdmin(principal) &&
        !(await this.readers.mayOpen(tx, principal.personId, found))
      ) {
        throw AppException.notFound();
      }
      if (rule.auditedDownload) {
        await this.audit.record(tx, {
          action: 'file.download',
          societyId: found.society_id,
          institutionId: found.institution_id,
          entityType: 'file',
          entityId: found.id,
        });
      }
      return found;
    });
    // A public file has an address anyone can read, and no link that expires.
    const publicUrl = this.publicUrlOf(file);
    if (publicUrl) return { url: publicUrl, expiresAt: null };
    return this.storage.createDownload({
      key: file.object_key,
      contentType: file.content_type,
      fileName: file.original_filename,
      expiresAt: new Date(this.clock.now().getTime() + TICKET_SECONDS * 1000),
    });
  }

  /**
   * Where an upload belongs: the Society for its logo (purpose 1), otherwise an Institution, which for a platform
   * payment proof (purpose 15) Super Admin names and for the rest is one in scope.
   */
  private async uploadTarget(principal: Principal, body: RequestUploadDto): Promise<UploadTarget> {
    const [wanted, unwanted] =
      body.purpose === FilePurpose.SocietyLogo
        ? (['societyId', 'institutionId'] as const)
        : (['institutionId', 'societyId'] as const);
    if (body[unwanted] !== undefined) {
      throw AppException.validation([fieldError(unwanted, FieldErrorCode.FIELD_NOT_ALLOWED)]);
    }
    const id = body[wanted];
    if (id === undefined) {
      throw AppException.validation([fieldError(wanted, FieldErrorCode.REQUIRED)]);
    }
    if (wanted === 'societyId') {
      // Only Super Admin uploads a Society's logo (the purpose's rule), and from the console, with no Society chosen.
      const tenant = await this.scope.requirePlatformSociety(principal, id);
      return { societyId: id, institutionId: null, tenant };
    }
    return body.purpose === FilePurpose.PlatformPaymentProof
      ? this.scope.requirePlatformInstitution(principal, id)
      : this.scope.requireInstitution(principal, id);
  }

  private publicUrlOf(file: FileRow): string | undefined {
    return PURPOSES[file.purpose as FilePurpose]?.isPublic
      ? this.storage.publicUrl(file.object_key)
      : undefined;
  }
}

const isAdmin = (principal: Principal): boolean =>
  principal.roleCode === RoleCode.SocietyOwner || principal.roleCode === RoleCode.InstitutionAdmin;

const alreadyConfirmed = (): AppException =>
  new AppException(HttpStatus.CONFLICT, ErrorCode.ALREADY_CONFIRMED);
