import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import { fieldError } from '../../common/validation/field-error.js';
import { AuditService } from '../../platform/audit/index.js';
import { isDuplicateOn, type Tx } from '../../platform/database/index.js';
import { FileDirectory, FilePurpose, type FileLinks } from '../../platform/files/index.js';
import { SocietyDeletionRecords } from '../../platform/tenancy/index.js';
import { DueProofRepository, type DueProofRow } from './due-proof.repository.js';
import type { DueRow } from './due.repository.js';
import { dueFileName } from './due.rules.js';

/** The unique key by which a file proves one due (migration 0092). */
const ONE_DUE_PER_FILE = 'uq_platform_due_proofs_file';

/** What an audit entry says of a proof. */
type ProofValues = Partial<Pick<DueProofRow, 'file_id' | 'shown_to_school'>>;

/** A due's proof as its full view needs it. */
export interface ProofRecord {
  contentType: string;
  sizeBytes: number;
  attachedAt: Date;
  attachedBy: string;
  shownToSchool: boolean;
}

/** The file that proves a due, and whether the school is shown it: `undefined` leaves that as it is. */
export interface ProofChoice {
  fileId: string;
  showToSchool: boolean | undefined;
}

/**
 * The proof that a Paid due was paid (PRD 9.3): one file for a due, BravyNix's own until Super Admin shows it to the
 * school. Its audit entries are of their own kind (`platform_due_proof`, filed under the due), which no school is shown.
 */
@Injectable()
export class DueProofs {
  constructor(
    private readonly proofs: DueProofRepository,
    private readonly files: FileDirectory,
    private readonly deletions: SocietyDeletionRecords,
    private readonly audit: AuditService,
  ) {}

  /**
   * Makes the file the proof of the due, in place of any it has; the one it replaces is removed, and a new one is not
   * shown to the school unless the choice says so. 409 `INVALID_STATE` once the Society's data is being deleted; 404 for
   * a file that cannot be seen; 400 `INVALID_VALUE` on `field` for one that is not a Ready proof of the due's
   * Institution, or that already proves another due. The same file again changes at most whether the school is shown it.
   */
  async set(
    tx: Tx,
    principal: Principal,
    due: DueRow,
    { fileId, showToSchool }: ProofChoice,
    field: string,
  ): Promise<void> {
    if (!(await this.deletions.holdBeforePurge(tx, due.society_id))) {
      throw AppException.conflict(ErrorCode.INVALID_STATE);
    }
    const current = await this.proofs.find(tx, due.id);
    if (current?.file_id === fileId) {
      await this.showAs(tx, due, current, showToSchool ?? current.shown_to_school);
      return;
    }
    await this.files.requireReady(
      tx,
      fileId,
      {
        purpose: FilePurpose.PlatformPaymentProof,
        institutionId: due.institution_id,
        societyId: due.society_id,
      },
      field,
    );
    const taken = () => AppException.validation([fieldError(field, FieldErrorCode.INVALID_VALUE)]);
    if (await this.proofs.findByFile(tx, fileId)) throw taken();
    if (current) await this.drop(tx, current);
    try {
      await this.proofs.insert(tx, {
        created_by: principal.personId,
        society_id: due.society_id,
        institution_id: due.institution_id,
        due_id: due.id,
        file_id: fileId,
        shown_to_school: showToSchool ?? false,
      });
    } catch (error) {
      // Another due took the file between the two statements.
      if (isDuplicateOn(error, ONE_DUE_PER_FILE)) throw taken();
      throw error;
    }
    await this.record(tx, current ? 'replace' : 'add', due, {
      before: current && { file_id: current.file_id, shown_to_school: current.shown_to_school },
      after: { file_id: fileId, shown_to_school: showToSchool ?? false },
    });
  }

  /** Shows the due's proof to its school, or hides it again. 404 when the due has none. */
  async show(tx: Tx, due: DueRow, shown: boolean): Promise<void> {
    await this.showAs(tx, due, await this.require(tx, due.id), shown);
  }

  /** Takes the proof off the due and removes its file. 404 when it has none. */
  async clear(tx: Tx, due: DueRow): Promise<void> {
    await this.takeOff(tx, due, await this.require(tx, due.id));
  }

  /** `clear` for a due that may have no proof: one whose payment is undone. */
  async clearAny(tx: Tx, due: DueRow): Promise<void> {
    const current = await this.proofs.find(tx, due.id);
    if (current) await this.takeOff(tx, due, current);
  }

  /** Links to look at the proof and to save it, which is recorded. 404 when the due has none, or its file is gone. */
  async links(tx: Tx, due: DueRow): Promise<FileLinks> {
    return this.linksTo(tx, due, await this.require(tx, due.id));
  }

  /** `links` for the school: 404 also for a proof it is not shown. */
  async shownLinks(tx: Tx, due: DueRow): Promise<FileLinks> {
    const current = await this.require(tx, due.id);
    if (!current.shown_to_school) throw AppException.notFound();
    return this.linksTo(tx, due, current);
  }

  /** Whether the school has a proof of the due to open. */
  async isShown(tx: Tx, dueId: string): Promise<boolean> {
    return (await this.proofs.find(tx, dueId))?.shown_to_school ?? false;
  }

  async view(tx: Tx, dueId: string): Promise<ProofRecord | null> {
    const proof = await this.proofs.find(tx, dueId);
    if (!proof) return null;
    const file = (await this.files.briefs(tx, [proof.file_id])).get(proof.file_id)!;
    return {
      contentType: file.contentType,
      sizeBytes: file.sizeBytes,
      attachedAt: proof.created_at,
      attachedBy: proof.created_by,
      shownToSchool: proof.shown_to_school,
    };
  }

  private async require(tx: Tx, dueId: string): Promise<DueProofRow> {
    const found = await this.proofs.find(tx, dueId);
    if (!found) throw AppException.notFound();
    return found;
  }

  private async linksTo(tx: Tx, due: DueRow, proof: DueProofRow): Promise<FileLinks> {
    await this.record(tx, 'open', due, {});
    const links = await this.files.previewAndDownload(
      tx,
      proof.file_id,
      FilePurpose.PlatformPaymentProof,
      dueFileName('payment-proof', due.invoice_no),
    );
    if (!links) throw AppException.notFound();
    return links;
  }

  /** Writes nothing when the school is already shown, or not shown, the proof as asked. */
  private async showAs(tx: Tx, due: DueRow, proof: DueProofRow, shown: boolean): Promise<void> {
    if (proof.shown_to_school === shown) return;
    await this.proofs.show(tx, proof.id, shown);
    await this.record(tx, shown ? 'show_to_school' : 'hide_from_school', due, {
      before: { shown_to_school: proof.shown_to_school },
      after: { shown_to_school: shown },
    });
  }

  private async takeOff(tx: Tx, due: DueRow, proof: DueProofRow): Promise<void> {
    await this.drop(tx, proof);
    await this.record(tx, 'remove', due, { before: { file_id: proof.file_id } });
  }

  private async drop(tx: Tx, proof: DueProofRow): Promise<void> {
    await this.proofs.remove(tx, proof.id);
    await this.files.discard(tx, proof.file_id);
  }

  private async record(
    tx: Tx,
    verb: 'add' | 'replace' | 'remove' | 'open' | 'show_to_school' | 'hide_from_school',
    due: DueRow,
    values: { before?: ProofValues; after?: ProofValues },
  ): Promise<void> {
    await this.audit.record(tx, {
      action: `platform_due_proof.${verb}`,
      societyId: due.society_id,
      institutionId: due.institution_id,
      entityType: 'platform_due_proof',
      entityId: due.id,
      ...values,
    });
  }
}
