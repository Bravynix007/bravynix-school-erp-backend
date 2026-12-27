import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { FileLinks } from '../../platform/files/index.js';
import { DueProofs, type ProofChoice } from './due-proofs.js';
import type { DueResource } from './due.resource.js';
import { requirePaid } from './due.rules.js';
import { DueService } from './due.service.js';

/**
 * PLT-65 to PLT-67 and PLT-73: Super Admin attaches, shows, removes and opens the proof that a due was paid. The due's
 * own row is not touched, so these take no `version`; they lock the due, so two at once are one after the other.
 */
@Injectable()
export class DueProofService {
  constructor(
    private readonly proofs: DueProofs,
    private readonly details: DueService,
  ) {}

  /** PLT-65: the due must be Paid (409 `INVALID_STATE`); see `DueProofs.set` for the file. */
  async attach(principal: Principal, dueId: string, choice: ProofChoice): Promise<DueResource> {
    await this.details.onDue(principal, dueId, (tx, due) => {
      requirePaid(due.due_status);
      return this.proofs.set(tx, principal, due, choice, 'fileId');
    });
    return this.details.get(principal, dueId);
  }

  /** PLT-73: shows the proof to the school or hides it again; 404 when the due has no proof. */
  async show(principal: Principal, dueId: string, shown: boolean): Promise<DueResource> {
    await this.details.onDue(principal, dueId, (tx, due) => this.proofs.show(tx, due, shown));
    return this.details.get(principal, dueId);
  }

  /** PLT-66: 404 when the due has no proof. */
  async remove(principal: Principal, dueId: string): Promise<DueResource> {
    await this.details.onDue(principal, dueId, (tx, due) => this.proofs.clear(tx, due));
    return this.details.get(principal, dueId);
  }

  /** PLT-67: links to look at the proof and to save it; 404 when the due has none, or its file is gone. */
  async links(principal: Principal, dueId: string): Promise<FileLinks> {
    return this.details.onDue(principal, dueId, (tx, due) => this.proofs.links(tx, due));
  }
}
