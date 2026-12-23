import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { Clock } from '../../common/time/clock.js';
import { DatabaseService } from '../../platform/database/index.js';
import { InstitutionDirectory, ScopeService } from '../../platform/tenancy/index.js';
import { PriceRateRepository } from './price-rate.repository.js';
import { ownerInstitutionRates, type OwnerInstitutionRates } from './price-rate.resource.js';

/**
 * BIL-03 (PRD 3.2, 9.2): a Society Owner reads what BravyNix charges per student in each active Institution of their
 * Society, today and from a later date. Read only. The database shows an Owner their own Society's rates and no others.
 */
@Injectable()
export class OwnerPriceRateService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rates: PriceRateRepository,
    private readonly institutions: InstitutionDirectory,
    private readonly scope: ScopeService,
    private readonly clock: Clock,
  ) {}

  /** Every active Institution of the Society by name, with an Institution that has no rate yet listed too. */
  async list(principal: Principal): Promise<ApiResult<OwnerInstitutionRates[]>> {
    const scope = await this.scope.forPrincipal(principal);
    const ids = scope.institutions.map((institution) => institution.id);
    const today = this.clock.todayIst();
    const items = await this.database.transaction(scope.tenant, async (tx) => {
      const [names, rows] = await Promise.all([
        this.institutions.names(tx, ids),
        this.rates.ofInstitutions(tx, ids),
      ]);
      return [...names.values()]
        .toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
        .map(({ id, name }) =>
          ownerInstitutionRates(
            { id, name },
            rows.filter((row) => row.institution_id === id),
            today,
          ),
        );
    });
    return ApiResult.list(items, null);
  }
}
