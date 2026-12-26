import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import { newId } from '../../common/ids/ids.js';
import { Clock } from '../../common/time/clock.js';
import { fieldError } from '../../common/validation/field-error.js';
import type { Tx } from '../database/index.js';
import {
  PRIVATE_BUCKET,
  PUBLIC_BUCKET,
  PURPOSES,
  TICKET_SECONDS,
  keepUntil,
  type FilePurpose,
} from './file-purposes.js';
import { FilesRepository, isDue } from './files.repository.js';
import { ObjectStorage, type DownloadTicket } from './object-storage.js';

const READY = 2;

/** A picture or PDF to look at and to keep, both links good until `expiresAt`. */
export interface FileLinks {
  previewUrl: string;
  downloadUrl: string;
  contentType: string;
  expiresAt: Date;
}

/** What a list shows of a private file: never its key or bucket (API design 7.3). */
export interface FileBrief {
  id: string;
  contentType: string;
  sizeBytes: number;
  /** The name the uploader gave, for the purposes that keep it. */
  fileName: string | null;
}

/**
 * What other modules need of a file when a record points at one (API design 15.1): the file exists and the caller
 * may see it (404, row-level security hides another Society's), and it is a Ready file of the purpose the field
 * takes, in the Institution of the record (400 `INVALID_VALUE` on the field); a Society's own file names no Institution,
 * and a record that names its Society takes only a file of that Society. A record that already points at a
 * file keeps it; only a new link is checked. A file past its `delete_after` is as good as gone: the worker removes its
 * object at its next sweep, so it is not Ready for a new link or an operation (DDD 16.4).
 */
@Injectable()
export class FileDirectory {
  constructor(
    private readonly files: FilesRepository,
    private readonly storage: ObjectStorage,
    private readonly clock: Clock,
  ) {}

  async requireReady(
    tx: Tx,
    fileId: string,
    expect: { purpose: FilePurpose; institutionId: string | null; societyId?: string },
    field: string,
  ): Promise<void> {
    const file = await this.files.find(tx, fileId);
    if (!file) throw AppException.notFound();
    if (
      file.file_status !== READY ||
      isDue(file, this.clock.now()) ||
      file.purpose !== expect.purpose ||
      file.institution_id !== expect.institutionId ||
      (expect.societyId !== undefined && file.society_id !== expect.societyId)
    ) {
      throw AppException.validation([fieldError(field, FieldErrorCode.INVALID_VALUE)]);
    }
  }

  /**
   * A file a person uploaded to start an operation on it (an import): the caller can see it (404 otherwise), and it is a
   * file of the purpose, in the Institution, that this person uploaded (400 `INVALID_VALUE` on the field). A record of
   * the whole Society names no Institution (`null`), and takes a file of any Institution the uploader reached. It is
   * also Ready, else 422 `FILE_NOT_READY`: the upload was not confirmed, or the file was refused or removed.
   */
  async requireUploaded(
    tx: Tx,
    fileId: string,
    expect: { purpose: FilePurpose; institutionId: string | null; uploadedBy: string },
    field: string,
  ): Promise<void> {
    const file = await this.files.find(tx, fileId);
    if (!file) throw AppException.notFound();
    if (
      file.purpose !== expect.purpose ||
      (expect.institutionId !== null && file.institution_id !== expect.institutionId) ||
      file.created_by !== expect.uploadedBy
    ) {
      throw AppException.validation([fieldError(field, FieldErrorCode.INVALID_VALUE)]);
    }
    if (file.file_status !== READY || isDue(file, this.clock.now())) {
      throw AppException.businessRule(ErrorCode.FILE_NOT_READY);
    }
  }

  /** The Institution a file was uploaded for, or null when the file cannot be seen. */
  async institutionOf(tx: Tx, fileId: string): Promise<string | null> {
    return (await this.files.find(tx, fileId))?.institution_id ?? null;
  }

  /**
   * The address of each Ready public file among `ids` (an event image), by ID, for anyone the record is shown to: the
   * row of a public file is readable across the Society, and its object needs no signature (DDD 16.1). A file that is
   * gone, or whose time to be deleted has come, has no address.
   */
  async publicUrls(tx: Tx, ids: readonly string[]): Promise<Map<string, string>> {
    const now = this.clock.now();
    return new Map(
      (await this.files.findMany(tx, ids))
        .filter(
          (row) =>
            row.storage_bucket === PUBLIC_BUCKET && row.file_status === READY && !isDue(row, now),
        )
        .map((row) => [row.id, this.storage.publicUrl(row.object_key)]),
    );
  }

  /**
   * Where the content of a Ready file is, for the module that owns it to `read` once its transaction has ended: no
   * connection and no lock waits on the store. `null` for no file, and for one that is not there or not Ready.
   */
  async keyOf(tx: Tx, fileId: string | null): Promise<string | null> {
    if (fileId === null) return null;
    const file = await this.files.find(tx, fileId);
    return file?.file_status === READY ? file.object_key : null;
  }

  /** What is stored under a key `keyOf` gave (at most 5 MB); `null` for no key, and when nothing is stored. */
  async read(key: string | null): Promise<Buffer | null> {
    return key === null ? null : this.storage.read(key);
  }

  /**
   * A file the server made itself (a receipt PDF, an export), stored and recorded as Ready in one step, with no
   * uploader. The object's key is made from `token` (the job that made it), so a job that is claimed again finds the
   * file it made and makes no second one. A purpose kept for some days (an export) gets its `delete_after`, so the
   * file sweep removes it then. The ID of the file.
   */
  async storeMade(
    tx: Tx,
    made: {
      societyId: string;
      institutionId: string;
      purpose: FilePurpose;
      token: string;
      fileName: string;
      bytes: Buffer;
    },
  ): Promise<string> {
    const key = `${made.societyId}/${made.institutionId}/${made.purpose}/${made.token}`;
    const found = await this.files.findByKey(tx, key);
    if (found) return found.id;
    const rule = PURPOSES[made.purpose];
    const contentType = rule.contentTypes[0]!;
    await this.storage.store(key, made.bytes, contentType);
    const now = this.clock.now();
    const row = await this.files.insert(tx, {
      id: newId(),
      society_id: made.societyId,
      institution_id: made.institutionId,
      created_by: null,
      storage_bucket: rule.isPublic ? PUBLIC_BUCKET : PRIVATE_BUCKET,
      object_key: key,
      purpose: made.purpose,
      content_type: contentType,
      size_bytes: made.bytes.length,
      original_filename: made.fileName,
      checksum_sha256: createHash('sha256').update(made.bytes).digest(),
      file_status: READY,
      confirmed_at: now,
      delete_after: keepUntil(made.purpose, now),
    });
    return row.id;
  }

  /** Lets go of a file nothing needs any more: the worker removes its object at its next sweep (DDD 16.4). */
  async discard(tx: Tx, fileId: string): Promise<void> {
    await this.files.update(tx, fileId, { delete_after: this.clock.now() });
  }

  /**
   * A five-minute link to a Ready file of the purpose, for the module that owns the record that points at it: that
   * module has already checked who may see the record. `null` when the file is gone, is not Ready or is another purpose.
   */
  async linkTo(tx: Tx, fileId: string, purpose: FilePurpose): Promise<DownloadTicket | null> {
    const file = await this.readyFile(tx, fileId, purpose);
    if (!file) return null;
    return this.storage.createDownload({
      key: file.object_key,
      contentType: file.content_type,
      fileName: file.original_filename,
      expiresAt: new Date(this.clock.now().getTime() + TICKET_SECONDS * 1000),
    });
  }

  /**
   * Two five-minute links to a Ready picture or PDF of the purpose, for the module that owns the record that points at
   * it: one shows it in the browser, one saves it as `name` with the ending of its type. `null` as `linkTo`.
   */
  async previewAndDownload(
    tx: Tx,
    fileId: string,
    purpose: FilePurpose,
    name: string,
  ): Promise<FileLinks | null> {
    const file = await this.readyFile(tx, fileId, purpose);
    if (!file) return null;
    const expiresAt = new Date(this.clock.now().getTime() + TICKET_SECONDS * 1000);
    const link = (inline: boolean) =>
      this.storage.createDownload({
        key: file.object_key,
        contentType: file.content_type,
        fileName: `${name}.${file.content_type.split('/')[1]!}`,
        expiresAt,
        inline,
      });
    const [preview, download] = await Promise.all([link(true), link(false)]);
    return {
      previewUrl: preview.url,
      downloadUrl: download.url,
      contentType: file.content_type,
      expiresAt,
    };
  }

  /** The files the caller can see among `ids`, by ID. */
  async briefs(tx: Tx, ids: readonly string[]): Promise<Map<string, FileBrief>> {
    const rows = await this.files.findMany(tx, ids);
    return new Map(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          contentType: row.content_type,
          sizeBytes: row.size_bytes,
          fileName: row.original_filename,
        },
      ]),
    );
  }

  /** The file, if the caller sees it, and it is a Ready file of the purpose that is not on its way out. */
  private async readyFile(tx: Tx, fileId: string, purpose: FilePurpose) {
    const file = await this.files.find(tx, fileId);
    return file &&
      file.file_status === READY &&
      file.purpose === purpose &&
      !isDue(file, this.clock.now())
      ? file
      : undefined;
  }
}
