import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { DatabaseService, platformTenant, type Tx } from '../../platform/database/index.js';
import { FileDirectory, FilePurpose, type FileLinks } from '../../platform/files/index.js';
import { DueProofs } from './due-proofs.js';
import { DueRepository, type DueRow } from './due.repository.js';
import type { DueResource } from './due.resource.js';
import { requirePaid } from './due.rules.js';
import { DueService } from './due.service.js';

/**
 * PLT-65 to PLT-67: Super Admin attaches, removes and opens the proof that a due was paid. The due's own row is not
 * touched (a Paid due is final), so these take no `version`; they lock the due, so two at once are one after the other.
 */
@Injectable()
export class DueProofService {
  constructor(
    private readonly database: DatabaseService,
    private readonly dues: DueRepository,
    private readonly proofs: DueProofs,
    private readonly files: FileDirectory,
    private readonly details: DueService,
  ) {}

  /** PLT-65: the due must be Paid (409 `INVALID_STATE`); see `DueProofs.set` for the file. */
  async attach(principal: Principal, dueId: string, fileId: string): Promise<DueResource> {
    await this.onDue(principal, dueId, (tx, due) => {
      requirePaid(due.due_status);
      return this.proofs.set(tx, principal, due, fileId, 'fileId');
    });
    return this.details.get(principal, dueId);
  }

  /** PLT-66: 404 when the due has no proof. */
  async remove(principal: Principal, dueId: string): Promise<DueResource> {
    await this.onDue(principal, dueId, (tx, due) => this.proofs.clear(tx, due));
    return this.details.get(principal, dueId);
  }

  /** PLT-67: links to look at the proof and to save it; 404 when the due has none, or its file is gone. */
  async links(principal: Principal, dueId: string): Promise<FileLinks> {
    return this.onDue(principal, dueId, async (tx, due) => {
      const fileId = await this.proofs.open(tx, due);
      const links = await this.files.previewAndDownload(
        tx,
        fileId,
        FilePurpose.PlatformPaymentProof,
        `payment-proof-${due.invoice_no}`,
      );
      if (!links) throw AppException.notFound();
      return links;
    });
  }

  /** Runs `work` on the locked due, in a transaction that names its Society and Institution; 404 for an unknown one. */
  private async onDue<Result>(
    principal: Principal,
    dueId: string,
    work: (tx: Tx, due: DueRow) => Promise<Result>,
  ): Promise<Result> {
    const known = await this.database.transaction(platformTenant(principal), (tx) =>
      this.mustFind(tx, dueId),
    );
    const tenant = platformTenant(principal, known.society_id, [known.institution_id]);
    return this.database.transaction(tenant, async (tx) =>
      work(tx, await this.mustFind(tx, dueId, true)),
    );
  }

  private async mustFind(tx: Tx, dueId: string, lock = false): Promise<DueRow> {
    const found = await this.dues.find(tx, dueId, lock);
    if (!found) throw AppException.notFound();
    return found;
  }
}
