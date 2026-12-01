import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { toCents } from '../../common/money/money.js';
import type { Tx } from '../../platform/database/index.js';
import { FeeAccountRepository } from './fee-account.repository.js';
import { FeeAccountSync } from './fee-account.sync.js';
import { FeeStructureRepository } from './fee-structure.repository.js';

/** Where students are enrolled: the section of a class, in the year of an Institution. */
export interface FeePlace {
  institutionId: string;
  academicYearId: string;
  classId: string;
  sectionId: string;
}

/**
 * What People asks of Fees when a student joins, moves or leaves (PRD 8.5, DDD 13.1): the student's account follows.
 * It runs in the caller's transaction, takes the class lock of the year before anything else, then the structures, then
 * the accounts, as every other writer of accounts does, so a structure added at the same moment neither misses the
 * student nor bills them twice. A student with no structure has no account.
 */
@Injectable()
export class FeeAccounts {
  constructor(
    private readonly structures: FeeStructureRepository,
    private readonly accounts: FeeAccountRepository,
    private readonly sync: FeeAccountSync,
  ) {}

  /**
   * These enrolments now sit in the section: each is billed through the section's structure, else the class's. An
   * enrolment with an account has it moved and recomputed (a closed one reopened), unless it is billed through that
   * structure already; one without gets a new account. When there is no structure, an account that holds no payment is
   * closed, and one that holds a payment is 422 `FEE_STRUCTURE_REQUIRED`, since its receipts would belong to nothing.
   * 422 `WOULD_OVERPAY` when the new structure comes to less than a student has paid. `previousClassId` is the class
   * the enrolments came from when the class itself was corrected: both classes are held, in ID order.
   */
  async place(
    tx: Tx,
    place: FeePlace,
    enrolmentIds: readonly string[],
    previousClassId?: string,
  ): Promise<void> {
    if (enrolmentIds.length === 0) return;
    await this.holdClasses(
      tx,
      place.institutionId,
      place.academicYearId,
      previousClassId === undefined ? [place.classId] : [place.classId, previousClassId],
    );
    const ofClass = await this.structures.classStructure(
      tx,
      place.academicYearId,
      place.classId,
      true,
    );
    const seen = await this.structures.sectionStructure(tx, place.academicYearId, place.sectionId);
    const own = seen && (await this.structures.find(tx, seen.id, true));
    const row = own ?? ofClass;
    const existing = await this.accounts.ofEnrolments(tx, enrolmentIds);
    if (!row) {
      if (existing.some((account) => toCents(account.paid_amount) > 0n)) {
        throw AppException.businessRule(ErrorCode.FEE_STRUCTURE_REQUIRED);
      }
      await this.sync.close(tx, existing);
      return;
    }
    const billed = new Set(
      existing
        .filter((account) => account.fee_structure_id === row.id && account.account_status === 1)
        .map((account) => account.student_enrolment_id),
    );
    await this.sync.bill(
      tx,
      {
        row,
        categories: await this.structures.categories(tx, row.id),
        plan: await this.structures.instalments(tx, row.id),
      },
      enrolmentIds.filter((id) => !billed.has(id)),
    );
  }

  /**
   * Takes the class locks of the year for these classes, in ID order, before the caller's first `place`. A writer that
   * will place students in several classes (the CSV import) takes them all at once this way: `place` then takes a lock
   * it holds already, which costs nothing, and no other writer, which also takes its classes in ID order, can wait for
   * one while holding another.
   */
  async holdClasses(
    tx: Tx,
    institutionId: string,
    academicYearId: string,
    classIds: readonly string[],
  ): Promise<void> {
    for (const classId of new Set(classIds.toSorted())) {
      await this.structures.lockClass(tx, institutionId, academicYearId, classId);
    }
  }

  /** The enrolment was cancelled (a student added by mistake): its account closes and its receipts stay as they are. */
  async cancel(tx: Tx, place: Omit<FeePlace, 'sectionId'>, enrolmentId: string): Promise<void> {
    await this.structures.lockClass(tx, place.institutionId, place.academicYearId, place.classId);
    await this.sync.close(tx, await this.accounts.ofEnrolments(tx, [enrolmentId]));
  }
}
