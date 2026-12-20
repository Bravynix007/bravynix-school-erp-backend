import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { DatabaseService } from '../../platform/database/index.js';
import { ScopeService } from '../../platform/tenancy/index.js';
import { AcademicYearDirectory } from '../academic-setup/index.js';
import { FeeAccountRepository } from './fee-account.repository.js';
import { feesSnapshot, type FeesSnapshot } from './fee-snapshot.rules.js';

/**
 * HOME-01 (API design 10.27): what the Institution's current year has billed, collected and still has pending, over
 * every open account, for the Owner's and the Admin's home. The same sums FEE-06 shows for a class, taken over all of
 * them.
 */
@Injectable()
export class FeeSnapshot {
  constructor(
    private readonly database: DatabaseService,
    private readonly accounts: FeeAccountRepository,
    private readonly scope: ScopeService,
    private readonly years: AcademicYearDirectory,
  ) {}

  /** 404 for an Institution the caller does not reach; `null` while the Institution has no current year. */
  async ofInstitution(principal: Principal, institutionId: string): Promise<FeesSnapshot | null> {
    const context = await this.scope.requireInstitution(principal, institutionId);
    return this.database.transaction(context.tenant, async (tx) => {
      const yearId = await this.years.currentId(tx, institutionId);
      if (yearId === null) return null;
      return feesSnapshot(await this.accounts.yearTotals(tx, institutionId, yearId));
    });
  }
}
