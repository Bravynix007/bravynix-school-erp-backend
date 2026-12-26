import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { DatabaseService, type Tx } from '../../platform/database/index.js';
import type { FileLinks } from '../../platform/files/index.js';
import { InstitutionDirectory, ScopeService } from '../../platform/tenancy/index.js';
import { DueProofs } from './due-proofs.js';
import { DueReceipts } from './due-receipts.js';
import { DueRepository, type DueRow } from './due.repository.js';
import { ownerDue, ownerDueLine, type OwnerDue, type OwnerDues } from './due.resource.js';
import { outstandingAmount } from './due.rules.js';

const NOTHING_DUE = '0.00';

/**
 * BIL-01, BIL-02, BIL-04 and BIL-05 (PRD 9.3): a Society Owner reads what BravyNix has
 * charged their Society. Nothing here changes a due. The database shows an Owner their own
 * Society's dues and no others, so a due of another Society is simply not found (404).
 */
@Injectable()
export class OwnerDueService {
  constructor(
    private readonly database: DatabaseService,
    private readonly dues: DueRepository,
    private readonly institutions: InstitutionDirectory,
    private readonly scope: ScopeService,
    private readonly receipts: DueReceipts,
    private readonly proofs: DueProofs,
  ) {}

  /** BIL-01: the total still due, whether any money is owed, and every due newest first. */
  async list(principal: Principal): Promise<OwnerDues> {
    const { tenant } = await this.scope.forPrincipal(principal);
    return this.database.transaction(tenant, async (tx) => {
      const rows = await this.dues.all(tx);
      const names = await this.namesOf(tx, rows);
      const totalDueAmount = outstandingAmount(rows);
      return {
        // A due of 0.00 is listed but owes nothing, so the banner reads "All dues are paid" (BravyNix, 1 Nov 2026).
        banner: { totalDueAmount, hasOpenDues: totalDueAmount !== NOTHING_DUE },
        dues: rows.map((row) => ownerDueLine(row, names)),
      };
    });
  }

  /** BIL-02: 404 for an unknown due or one of another Society. */
  async get(principal: Principal, dueId: string): Promise<OwnerDue> {
    return this.onDue(principal, dueId, async (tx, row) =>
      ownerDue(row, await this.namesOf(tx, [row]), await this.proofs.isShown(tx, row.id)),
    );
  }

  /** BIL-04: links to the receipt of a Paid due; 404 also once BravyNix has taken it back. */
  async receipt(principal: Principal, dueId: string): Promise<FileLinks> {
    return this.onDue(principal, dueId, (tx, row) => this.receipts.links(tx, row));
  }

  /** BIL-05: links to the proof of the payment, recorded; 404 unless BravyNix shows it to the school. */
  async paymentProof(principal: Principal, dueId: string): Promise<FileLinks> {
    return this.onDue(principal, dueId, (tx, row) => this.proofs.shownLinks(tx, row));
  }

  /**
   * Runs `work` on a due of the Owner's Society, in a transaction that names the due's own Institution: the Owner's
   * tenant holds only the active ones, and a school that was deactivated still has its receipts and proofs. 404 for
   * any other due.
   */
  private async onDue<Result>(
    principal: Principal,
    dueId: string,
    work: (tx: Tx, due: DueRow) => Promise<Result>,
  ): Promise<Result> {
    const { tenant } = await this.scope.forPrincipal(principal);
    const known = await this.database.transaction(tenant, (tx) => this.mustFind(tx, dueId));
    return this.database.transaction(
      { ...tenant, institutionIds: [known.institution_id] },
      async (tx) => work(tx, await this.mustFind(tx, dueId)),
    );
  }

  private async mustFind(tx: Tx, dueId: string): Promise<DueRow> {
    const row = await this.dues.find(tx, dueId);
    if (!row) throw AppException.notFound();
    return row;
  }

  private namesOf(tx: Tx, rows: readonly DueRow[]) {
    return this.institutions.names(tx, [...new Set(rows.map((row) => row.institution_id))]);
  }
}
