import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { AppException } from '../../common/http/app-exception.js';
import { DatabaseService } from '../../platform/database/index.js';
import { ScopeService, type InstitutionContext } from '../../platform/tenancy/index.js';
import { FeeAccountRepository } from './fee-account.repository.js';
import { FeePeople } from './fee-people.js';
import { FeeReceiptRepository } from './fee-receipt.repository.js';

/**
 * Where a request about one account or one receipt, named by its ID alone, takes place: the Institution of the record,
 * which the caller must reach. A record in another Society or in an Institution the caller does not reach is 404
 * (SDD 12.4).
 */
@Injectable()
export class FeeAccountAccess {
  constructor(
    private readonly database: DatabaseService,
    private readonly scope: ScopeService,
    private readonly accounts: FeeAccountRepository,
    private readonly receipts: FeeReceiptRepository,
    private readonly people: FeePeople,
  ) {}

  async ofAccount(principal: Principal, accountId: string): Promise<InstitutionContext> {
    const { tenant } = await this.scope.forPrincipal(principal);
    const found = await this.database.transaction(tenant, (tx) =>
      this.accounts.find(tx, accountId),
    );
    if (!found) throw AppException.notFound();
    return this.scope.requireInstitution(principal, found.institution_id);
  }

  /** An Owner or an Admin of the receipt's Institution, or the parent of the student it was paid for (PRD 8.4). */
  async ofReceipt(principal: Principal, receiptId: string): Promise<InstitutionContext> {
    if (principal.roleCode === RoleCode.StudentParent) {
      return this.people.parentContextOfEnrolment(principal, async (tx) => {
        const receipt = await this.receipts.find(tx, receiptId);
        const account = receipt && (await this.accounts.find(tx, receipt.fee_account_id));
        return account?.student_enrolment_id;
      });
    }
    const { tenant } = await this.scope.forPrincipal(principal);
    const found = await this.database.transaction(tenant, (tx) =>
      this.receipts.find(tx, receiptId),
    );
    if (!found) throw AppException.notFound();
    return this.scope.requireInstitution(principal, found.institution_id);
  }
}
