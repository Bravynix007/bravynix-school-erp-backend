import { HttpStatus, Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { toCents } from '../../common/money/money.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService, type AuditValues } from '../../platform/audit/index.js';
import {
  DatabaseService,
  duplicateOn,
  isDuplicateOn,
  platformTenant,
  type Tx,
} from '../../platform/database/index.js';
import { PersonDirectory } from '../../platform/identity/index.js';
import { InstitutionDirectory, type InstitutionRef } from '../../platform/tenancy/index.js';
import { DueRepository } from './due.repository.js';
import type { SetPriceRateDto } from './price-rate.dto.js';
import { PriceRateErrorCode, rateInForce, requireNotStarted } from './price-rate.rules.js';
import { PriceRateRepository, type PriceRateRow } from './price-rate.repository.js';
import {
  peopleOfRates,
  priceRateResource,
  priceRateResources,
  type PriceRateResource,
} from './price-rate.resource.js';

function auditView(row: PriceRateRow): AuditValues {
  return {
    rate_per_student_amount: row.rate_per_student_amount,
    effective_from_date: row.effective_from_date,
    note: row.note,
  };
}

function requireActive(institution: InstitutionRef): void {
  if (!institution.active) throw AppException.conflict(ErrorCode.INVALID_STATE);
}

/**
 * PLT-22, PLT-23, PLT-59 and PLT-60 (PRD 9.2): the rate history of an
 * Institution, a new rate, and a change to one that has not started. Super Admin
 * only; each write commits with its audit entry.
 */
@Injectable()
export class PriceRateService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rates: PriceRateRepository,
    private readonly dues: DueRepository,
    private readonly institutions: InstitutionDirectory,
    private readonly people: PersonDirectory,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** PLT-22: every rate, the latest start first, with the one in force today marked. */
  async history(
    principal: Principal,
    institutionId: string,
  ): Promise<ApiResult<PriceRateResource[]>> {
    const rows = await this.database.transaction(platformTenant(principal), async (tx) => {
      await this.require(tx, institutionId);
      return this.rates.history(tx, institutionId);
    });
    const people = await this.people.describe(peopleOfRates(rows));
    return ApiResult.list(priceRateResources(rows, this.clock.todayIst(), people), null);
  }

  /**
   * PLT-23: one rate per effective date, so a second for the same date is 409
   * `DUPLICATE`. A deactivated Institution or Society takes no new rate, 409
   * `INVALID_STATE`.
   */
  async set(
    principal: Principal,
    institutionId: string,
    body: SetPriceRateDto,
  ): Promise<PriceRateResource> {
    return this.write(principal, institutionId, async (tx, institution) => {
      requireActive(institution);
      const created = await this.add(tx, principal, institution, body);
      await this.record(tx, 'price_rate.set', created, { after: auditView(created) });
      return created;
    });
  }

  /**
   * PLT-59: a rate that has not started is edited. The old row is removed and a new one takes its place, so the values
   * of a rate are never rewritten. A body that changes nothing writes nothing. 404 for a rate that is not there (any
   * longer), 409 `RATE_STARTED`, `RATE_IN_USE`, and `DUPLICATE` and `INVALID_STATE` as for a new rate.
   */
  async replace(
    principal: Principal,
    institutionId: string,
    rateId: string,
    body: SetPriceRateDto,
  ): Promise<PriceRateResource> {
    return this.write(principal, institutionId, async (tx, institution) => {
      requireActive(institution);
      const current = await this.changeable(tx, institutionId, rateId);
      if (
        toCents(current.rate_per_student_amount) === toCents(body.ratePerStudentAmount) &&
        current.effective_from_date === body.effectiveFromDate &&
        current.note === (body.note ?? null)
      ) {
        return current;
      }
      await this.rates.remove(tx, current.id, principal.personId, this.clock.now());
      const created = await this.add(tx, principal, institution, body);
      await this.record(tx, 'price_rate.update', created, {
        before: auditView(current),
        after: auditView(created),
      });
      return created;
    });
  }

  /**
   * PLT-60: a rate that has not started is deleted: it leaves the history and frees its date, and the row is kept. 404,
   * 409 `RATE_STARTED` and `RATE_IN_USE` as PLT-59. A deactivated Institution's rate may still be deleted.
   */
  async remove(
    principal: Principal,
    institutionId: string,
    rateId: string,
  ): Promise<{ id: string; status: 0 }> {
    await this.write(principal, institutionId, async (tx) => {
      const current = await this.changeable(tx, institutionId, rateId);
      await this.rates.remove(tx, current.id, principal.personId, this.clock.now());
      await this.record(tx, 'price_rate.delete', current, { before: auditView(current) });
      return current;
    });
    return { id: rateId, status: 0 };
  }

  /** Runs one change to an Institution's rates and answers the rate it leaves, marked if it is in force today. */
  private async write(
    principal: Principal,
    institutionId: string,
    change: (tx: Tx, institution: InstitutionRef) => Promise<PriceRateRow>,
  ): Promise<PriceRateResource> {
    // The Society is only known once the Institution is read; the write then
    // opens a transaction that names both, as the audit policy needs.
    const known = await this.database.transaction(platformTenant(principal), (tx) =>
      this.require(tx, institutionId),
    );
    const tenant = platformTenant(principal, known.societyId, [institutionId]);
    const { row, history } = await this.database
      .transaction(tenant, async (tx) => {
        const changed = await change(tx, await this.require(tx, institutionId));
        return { row: changed, history: await this.rates.history(tx, institutionId) };
      })
      .catch((error: unknown) => {
        throw isDuplicateOn(error, 'uq_institution_price_rates_effective')
          ? duplicateOn('effectiveFromDate')
          : error;
      });
    const people = await this.people.describe(peopleOfRates([row]));
    return priceRateResource(row, rateInForce(history, this.clock.todayIst())?.id, people);
  }

  private add(
    tx: Tx,
    principal: Principal,
    institution: InstitutionRef,
    body: SetPriceRateDto,
  ): Promise<PriceRateRow> {
    return this.rates.insert(tx, {
      society_id: institution.societyId,
      institution_id: institution.id,
      rate_per_student_amount: body.ratePerStudentAmount,
      effective_from_date: body.effectiveFromDate,
      note: body.note ?? null,
      created_by: principal.personId,
    });
  }

  /** The rate that may still be edited or deleted: it stands, has not started and no due uses it. */
  private async changeable(tx: Tx, institutionId: string, rateId: string): Promise<PriceRateRow> {
    await this.rates.lock(tx, institutionId);
    const rate = await this.rates.find(tx, institutionId, rateId);
    if (!rate) throw AppException.notFound();
    requireNotStarted(rate, this.clock.todayIst());
    if (await this.dues.usesRate(tx, rate.id)) {
      throw new AppException(HttpStatus.CONFLICT, PriceRateErrorCode.RATE_IN_USE);
    }
    return rate;
  }

  /** 404 for an unknown Institution. */
  private async require(tx: Tx, institutionId: string): Promise<InstitutionRef> {
    const institution = await this.institutions.find(tx, institutionId);
    if (!institution) throw AppException.notFound();
    return institution;
  }

  /** The audit entry carries the Society and the Institution, so the Society's Owners can see it (API design 20.3). */
  private record(
    tx: Tx,
    action: string,
    row: PriceRateRow,
    values: { before?: AuditValues; after?: AuditValues },
  ): Promise<string> {
    return this.audit.record(tx, {
      action,
      institutionId: row.institution_id,
      societyId: row.society_id,
      entityType: 'institution_price_rate',
      entityId: row.id,
      ...values,
    });
  }
}
