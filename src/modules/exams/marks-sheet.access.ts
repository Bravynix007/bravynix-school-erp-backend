import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { DatabaseService } from '../../platform/database/index.js';
import { ScopeService, type InstitutionContext } from '../../platform/tenancy/index.js';
import { MarksSheetRepository } from './marks-sheet.repository.js';

/** Which Institution a marks sheet named by its ID alone belongs to, for the endpoints that take only the sheet. */
@Injectable()
export class MarksSheetAccess {
  constructor(
    private readonly database: DatabaseService,
    private readonly sheets: MarksSheetRepository,
    private readonly scope: ScopeService,
  ) {}

  /** The Institution of the sheet, which the caller must reach (404 for a sheet that is not there or out of reach). */
  async contextOf(principal: Principal, sheetId: string): Promise<InstitutionContext> {
    const { tenant } = await this.scope.forPrincipal(principal);
    const found = await this.database.transaction(tenant, (tx) => this.sheets.find(tx, sheetId));
    if (!found) throw AppException.notFound();
    return this.scope.requireInstitution(principal, found.institution_id);
  }
}
