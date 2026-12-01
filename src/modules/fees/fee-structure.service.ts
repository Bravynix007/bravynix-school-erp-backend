import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { authorIdsOf } from '../../common/http/author-stamps.js';
import { ErrorCode, FieldErrorCode, ResultCode } from '../../common/http/error-codes.js';
import { requireVersion } from '../../common/http/require-version.js';
import { newId } from '../../common/ids/ids.js';
import { fromCents, toCents } from '../../common/money/money.js';
import { fieldError } from '../../common/validation/field-error.js';
import { AuditService } from '../../platform/audit/index.js';
import {
  DatabaseService,
  insertStamp,
  updateStamp,
  type Tx,
} from '../../platform/database/index.js';
import { PersonDirectory } from '../../platform/identity/index.js';
import { ScopeService, type InstitutionContext } from '../../platform/tenancy/index.js';
import {
  AcademicYearDirectory,
  ClassDirectory,
  SectionDirectory,
} from '../academic-setup/index.js';
import { feeStructureAuditView } from './fee-structure.audit.js';
import type {
  CreateFeeStructureDto,
  FeeCategoryUpdateDto,
  GetFeeStructureQueryDto,
  UpdateFeeStructureDto,
} from './fee-structure.dto.js';
import { FeeAccountRepository } from './fee-account.repository.js';
import { FeeAccountSync } from './fee-account.sync.js';
import {
  FeeStructureRepository,
  type CategoryRow,
  type FeeStructureRow,
  type PlanRow,
} from './fee-structure.repository.js';
import { feeStructureResource, type FeeStructureResource } from './fee-structure.resource.js';
import {
  requireApplyTo,
  requireCategories,
  requireInstalments,
  translateFeeStructureError,
} from './fee-structure.rules.js';
import { FeePeople } from './fee-people.js';

/**
 * FEE-01 to FEE-03 (API design 9.9, 10.17): the fee structures of one Institution's academic year, one for a whole
 * class and one for a section that overrides it. A Society Owner and an Institution Admin of the Institution read and
 * add. Adding one opens an account for every student it bills, in the same transaction.
 */
@Injectable()
export class FeeStructureService {
  constructor(
    private readonly database: DatabaseService,
    private readonly structures: FeeStructureRepository,
    private readonly accounts: FeeAccountRepository,
    private readonly sync: FeeAccountSync,
    private readonly scope: ScopeService,
    private readonly years: AcademicYearDirectory,
    private readonly classes: ClassDirectory,
    private readonly sections: SectionDirectory,
    private readonly students: FeePeople,
    private readonly people: PersonDirectory,
    private readonly audit: AuditService,
  ) {}

  /**
   * FEE-01: the structure that applies to a class in a year (the Institution's current year when none is named), or
   * to one of its sections: the section's own, else the class's. 200 with `data: null` and code `NO_FEE_STRUCTURE`
   * when there is none.
   */
  async applying(
    principal: Principal,
    query: GetFeeStructureQueryDto,
  ): Promise<ApiResult<FeeStructureResource | null>> {
    const context = await this.scope.requireInstitution(principal, query.institutionId);
    const found = await this.database.transaction(context.tenant, async (tx) => {
      const yearId = await this.years.yearToRead(tx, context.institutionId, query.academicYearId);
      await this.classes.requireActive(tx, query.classId, context.institutionId, 'classId');
      if (query.sectionId !== undefined) {
        await this.requireSectionOf(tx, query.sectionId, query.classId, context.institutionId);
      }
      const own =
        query.sectionId === undefined
          ? undefined
          : await this.structures.sectionStructure(tx, yearId, query.sectionId);
      const row = own ?? (await this.structures.classStructure(tx, yearId, query.classId));
      return row && (await this.loaded(tx, row));
    });
    if (!found) return ApiResult.ok(null, ResultCode.NO_FEE_STRUCTURE);
    return ApiResult.ok(await this.resource(found.row, found.categories, found.plan));
  }

  /** FEE-03: one structure. A deactivated one is 404. */
  async get(principal: Principal, id: string): Promise<FeeStructureResource> {
    const context = await this.contextOf(principal, id);
    const found = await this.database.transaction(context.tenant, async (tx) => {
      const row = await this.structures.find(tx, id);
      if (!row || row.status === 0) throw AppException.notFound();
      return this.loaded(tx, row);
    });
    return this.resource(found.row, found.categories, found.plan);
  }

  /**
   * FEE-02: 409 `FEE_STRUCTURE_EXISTS`, 409 `DUPLICATE_CATEGORY`, 422 `SECTION_NOT_IN_CLASS`,
   * `INSTALMENT_DATE_OUTSIDE_YEAR`, `INSTALMENT_DATES_NOT_ASCENDING`, `WOULD_OVERPAY` (a section's student who has paid
   * more than the section's fees come to).
   */
  async create(principal: Principal, body: CreateFeeStructureDto): Promise<FeeStructureResource> {
    const context = await this.scope.requireInstitution(principal, body.institutionId);
    requireApplyTo(body.applyTo, body.sectionId);
    const net = requireCategories(body.categories);
    const created = await this.database
      .transaction(context.tenant, async (tx) => {
        await this.years.requireActive(
          tx,
          body.academicYearId,
          context.institutionId,
          'academicYearId',
        );
        const year = await this.years.openYear(tx, body.academicYearId, context.institutionId);
        if (!year) throw AppException.notFound();
        await this.classes.requireActive(tx, body.classId, context.institutionId, 'classId');
        if (body.sectionId !== undefined) {
          await this.requireSectionOf(
            tx,
            body.sectionId,
            body.classId,
            context.institutionId,
            true,
          );
        }
        requireInstalments(body.instalments, year);

        await this.structures.lockClass(
          tx,
          context.institutionId,
          body.academicYearId,
          body.classId,
        );
        // A section's students come from the class structure's accounts: hold it before any account (DDD 13.1).
        if (body.sectionId !== undefined) {
          await this.structures.classStructure(tx, body.academicYearId, body.classId, true);
        }
        const row = await this.structures.insert(tx, {
          id: newId(),
          society_id: context.societyId,
          institution_id: context.institutionId,
          academic_year_id: body.academicYearId,
          class_id: body.classId,
          section_id: body.sectionId ?? null,
          total_amount: fromCents(net),
          instalment_count: body.instalments.length,
          ...insertStamp(principal.personId),
        });
        const categories = (
          await this.structures.insertCategories(
            tx,
            body.categories.map((category, index) => ({
              id: newId(),
              society_id: context.societyId,
              institution_id: context.institutionId,
              fee_structure_id: row.id,
              category_name: category.categoryName.trim(),
              amount: category.amount,
              discount_amount: category.discountAmount ?? '0.00',
              display_order: category.displayOrder ?? index,
              ...insertStamp(principal.personId),
            })),
          )
        ).toSorted(byDisplayOrder);
        const plan = await this.structures.insertInstalments(
          tx,
          body.instalments.map((entry) => ({
            fee_structure_id: row.id,
            instalment_no: entry.instalmentNo,
            society_id: context.societyId,
            institution_id: context.institutionId,
            due_date: entry.dueDate,
            ...insertStamp(principal.personId),
          })),
        );
        const affected = await this.sync.bill(
          tx,
          { row, categories, plan },
          await this.billed(tx, row),
        );
        await this.audit.record(tx, {
          action: 'fee_structure.created',
          institutionId: row.institution_id,
          societyId: row.society_id,
          entityType: 'fee_structure',
          entityId: row.id,
          after: { ...feeStructureAuditView(row, categories, plan), affected_students: affected },
        });
        return { row, categories, plan, affected };
      })
      .catch((error: unknown) => {
        throw translateFeeStructureError(error);
      });
    return this.resource(created.row, created.categories, created.plan, created.affected);
  }

  /**
   * FEE-04: a request that changes nothing writes nothing. `categories` and `instalments` are whole lists: a category
   * with an `id` is kept (and may be renamed or repriced), one without is new, one left out is removed. Every account
   * under the structure is recomputed, in ID order, in the same transaction. 409 `CONFIRMATION_REQUIRED`
   * (`data.paidAccountCount`) when a student under it has an active receipt and `confirmAffectsPaidAccounts` is not
   * `true`; 422 `WOULD_OVERPAY` when a student would have paid more than the new total; 409 `DUPLICATE_CATEGORY`. A
   * closed academic year's structure is not changed (422 `REFERENCE_INACTIVE`, as FEE-02 refuses to create one).
   */
  async update(
    principal: Principal,
    id: string,
    body: UpdateFeeStructureDto,
  ): Promise<FeeStructureResource> {
    const context = await this.contextOf(principal, id);
    const done = await this.database
      .transaction(context.tenant, async (tx) => {
        const row = await this.lockedActive(tx, id);
        const current = await this.loaded(tx, row);
        requireVersion(current.row, body.version);
        await this.years.requireActive(
          tx,
          row.academic_year_id,
          row.institution_id,
          'academicYearId',
        );
        const net = body.categories === undefined ? undefined : requireCategories(body.categories);
        const keep = categoryIds(body.categories, current.categories);
        if (body.instalments !== undefined) {
          const year = await this.years.openYear(tx, row.academic_year_id, row.institution_id);
          if (!year) throw AppException.notFound();
          requireInstalments(body.instalments, year);
        }
        const changesCategories =
          body.categories !== undefined && categoriesChange(body.categories, current.categories);
        const changesPlan =
          body.instalments !== undefined && planChanges(body.instalments, current.plan);
        if (!changesCategories && !changesPlan) return { ...current, affected: undefined };

        const paid = await this.accounts.paidCount(tx, id);
        if (paid > 0 && body.confirmAffectsPaidAccounts !== true) {
          throw new AppException(409, ErrorCode.CONFIRMATION_REQUIRED, {
            details: { paidAccountCount: paid },
          });
        }
        let categories = current.categories;
        if (changesCategories) {
          categories = await this.applyCategories(
            tx,
            row,
            body.categories!,
            current.categories,
            keep,
            principal.personId,
          );
        }
        let plan = current.plan;
        if (changesPlan) {
          plan = await this.structures.replacePlan(
            tx,
            id,
            body.instalments!.map((entry) => ({
              fee_structure_id: id,
              instalment_no: entry.instalmentNo,
              society_id: row.society_id,
              institution_id: row.institution_id,
              due_date: entry.dueDate,
              ...insertStamp(principal.personId),
            })),
          );
        }
        const updated = await this.structures.update(tx, id, {
          ...(net === undefined ? {} : { total_amount: fromCents(net) }),
          ...(changesPlan ? { instalment_count: body.instalments!.length } : {}),
          ...updateStamp(principal.personId),
        });
        const open = await this.accounts.ofStructure(tx, id, true);
        const affected = await this.sync.bill(
          tx,
          { row: updated, categories, plan },
          open.map((account) => account.student_enrolment_id),
        );
        await this.audit.record(tx, {
          action: 'fee_structure.updated',
          institutionId: row.institution_id,
          societyId: row.society_id,
          entityType: 'fee_structure',
          entityId: id,
          before: feeStructureAuditView(current.row, current.categories, current.plan),
          after: {
            ...feeStructureAuditView(updated, categories, plan),
            affected_students: affected,
            paid_accounts: paid,
          },
        });
        return { row: updated, categories, plan, affected };
      })
      .catch((error: unknown) => {
        throw translateFeeStructureError(error);
      });
    return this.resource(done.row, done.categories, done.plan, done.affected);
  }

  /**
   * FEE-05: deactivates the structure. 409 `FEE_STRUCTURE_IN_USE` while a student under it has an active receipt. The
   * students of a section structure fall back to the class structure's fees when the class has one; otherwise their
   * accounts, which have no payment, are closed (a later structure for the class opens them again). Nothing is deleted.
   * 422 `REFERENCE_INACTIVE` for a closed academic year's structure.
   */
  async deactivate(principal: Principal, id: string): Promise<{ id: string; status: 0 }> {
    const context = await this.contextOf(principal, id);
    await this.database.transaction(context.tenant, async (tx) => {
      const row = await this.lockedActive(tx, id);
      await this.years.requireActive(
        tx,
        row.academic_year_id,
        row.institution_id,
        'academicYearId',
      );
      const current = await this.loaded(tx, row);
      if ((await this.accounts.paidCount(tx, id)) > 0) {
        throw AppException.conflict(ErrorCode.FEE_STRUCTURE_IN_USE);
      }
      const fallback =
        row.section_id === null
          ? undefined
          : await this.structures.classStructure(tx, row.academic_year_id, row.class_id, true);
      const updated = await this.structures.update(tx, id, {
        status: 0,
        ...updateStamp(principal.personId),
      });
      const open = await this.accounts.ofStructure(tx, id, true);
      let moved = 0;
      if (fallback) {
        moved = await this.sync.bill(
          tx,
          await this.loaded(tx, fallback),
          open.map((account) => account.student_enrolment_id),
        );
      } else {
        await this.sync.close(tx, open);
      }
      await this.audit.record(tx, {
        action: 'fee_structure.deactivated',
        institutionId: row.institution_id,
        societyId: row.society_id,
        entityType: 'fee_structure',
        entityId: id,
        before: feeStructureAuditView(current.row, current.categories, current.plan),
        after: {
          status: updated.status,
          moved_to_class_structure: moved,
          closed_accounts: fallback ? 0 : open.length,
        },
      });
    });
    return { id, status: 0 };
  }

  /**
   * The structure held for a change (DDD 13.1): the class, then the class structure when this is a section's, then the
   * structure itself; 404 when it is gone or deactivated.
   */
  private async lockedActive(tx: Tx, id: string): Promise<FeeStructureRow> {
    const seen = await this.structures.find(tx, id);
    if (!seen || seen.status === 0) throw AppException.notFound();
    await this.structures.lockClass(tx, seen.institution_id, seen.academic_year_id, seen.class_id);
    // The class structure before the section's, the order `place` and FEE-02 take them in.
    if (seen.section_id !== null) {
      await this.structures.classStructure(tx, seen.academic_year_id, seen.class_id, true);
    }
    const row = await this.structures.find(tx, id, true);
    if (!row || row.status === 0) throw AppException.notFound();
    return row;
  }

  /**
   * Brings the active categories to the list sent: the ones left out are deactivated (their names are free again), a
   * kept one takes its new name, amount, discount and place (names move in two steps so two categories can swap),
   * and a new one is added.
   */
  private async applyCategories(
    tx: Tx,
    row: FeeStructureRow,
    wanted: readonly FeeCategoryUpdateDto[],
    current: readonly CategoryRow[],
    kept: ReadonlySet<string>,
    author: string,
  ): Promise<CategoryRow[]> {
    const stamp = updateStamp(author);
    for (const category of current) {
      if (!kept.has(category.id)) {
        await this.structures.updateCategory(tx, category.id, { status: 0, ...stamp });
      }
    }
    const byId = new Map(current.map((category) => [category.id, category]));
    const edits = wanted.flatMap((entry, index) => {
      const before = entry.id === undefined ? undefined : byId.get(entry.id);
      return before ? [{ entry, before, index }] : [];
    });
    for (const { entry, before } of edits) {
      if (entry.categoryName.trim() !== before.category_name) {
        await this.structures.updateCategory(tx, before.id, { category_name: before.id, ...stamp });
      }
    }
    for (const { entry, before, index } of edits) {
      await this.structures.updateCategory(tx, before.id, {
        category_name: entry.categoryName.trim(),
        amount: entry.amount,
        discount_amount: entry.discountAmount ?? '0.00',
        display_order: entry.displayOrder ?? index,
        ...stamp,
      });
    }
    const added = wanted.flatMap((entry, index) =>
      entry.id === undefined
        ? [
            {
              id: newId(),
              society_id: row.society_id,
              institution_id: row.institution_id,
              fee_structure_id: row.id,
              category_name: entry.categoryName.trim(),
              amount: entry.amount,
              discount_amount: entry.discountAmount ?? '0.00',
              display_order: entry.displayOrder ?? index,
              ...insertStamp(author),
            },
          ]
        : [],
    );
    if (added.length > 0) await this.structures.insertCategories(tx, added);
    return this.structures.categories(tx, row.id);
  }

  /**
   * The enrolments a structure bills: for a section, the students sitting in it; for a class, those of the class who
   * sit in a section with no structure of its own (a class structure never bills a section that has one).
   */
  private async billed(tx: Tx, row: FeeStructureRow): Promise<string[]> {
    if (row.section_id !== null) {
      const placed = await this.students.billable(
        tx,
        row.academic_year_id,
        row.class_id,
        row.section_id,
      );
      return placed.map((student) => student.studentEnrolmentId);
    }
    const own = await this.structures.sectionsWithStructure(tx, row.academic_year_id, row.class_id);
    const placed = await this.students.billable(tx, row.academic_year_id, row.class_id);
    return placed
      .filter((student) => student.sectionId === null || !own.has(student.sectionId))
      .map((student) => student.studentEnrolmentId);
  }

  /** The section is one of this class and Institution (404 / 422 `SECTION_NOT_IN_CLASS`), and open when adding. */
  private async requireSectionOf(
    tx: Tx,
    sectionId: string,
    classId: string,
    institutionId: string,
    open = false,
  ): Promise<void> {
    const place = await this.sections.placeOf(tx, sectionId);
    if (place?.institutionId !== institutionId) throw AppException.notFound();
    if (place.classId !== classId) throw AppException.businessRule(ErrorCode.SECTION_NOT_IN_CLASS);
    if (open && !place.active) throw AppException.referenceInactive('sectionId');
  }

  /** The Institution of a structure named by its ID alone, which the caller must reach (404 otherwise). */
  private async contextOf(principal: Principal, id: string): Promise<InstitutionContext> {
    const { tenant } = await this.scope.forPrincipal(principal);
    const found = await this.database.transaction(tenant, (tx) => this.structures.find(tx, id));
    if (!found) throw AppException.notFound();
    return this.scope.requireInstitution(principal, found.institution_id);
  }

  private async loaded(
    tx: Tx,
    row: FeeStructureRow,
  ): Promise<{ row: FeeStructureRow; categories: CategoryRow[]; plan: PlanRow[] }> {
    return {
      row,
      categories: await this.structures.categories(tx, row.id),
      plan: await this.structures.instalments(tx, row.id),
    };
  }

  private async resource(
    row: FeeStructureRow,
    categories: readonly CategoryRow[],
    plan: readonly PlanRow[],
    affected?: number,
  ): Promise<FeeStructureResource> {
    const people = await this.people.describe(authorIdsOf([row]));
    return feeStructureResource(row, categories, plan, people, affected);
  }
}

/**
 * The ids an edited list keeps: each must be an active category of this structure and appear once (400 `INVALID_VALUE`
 * on `categories[i].id`).
 */
function categoryIds(
  wanted: readonly FeeCategoryUpdateDto[] | undefined,
  current: readonly CategoryRow[],
): ReadonlySet<string> {
  const known = new Set(current.map((category) => category.id));
  const seen = new Set<string>();
  const errors = (wanted ?? []).flatMap((entry, index) => {
    if (entry.id === undefined) return [];
    const bad = !known.has(entry.id) || seen.has(entry.id);
    seen.add(entry.id);
    return bad ? [fieldError(`categories[${String(index)}].id`, FieldErrorCode.INVALID_VALUE)] : [];
  });
  if (errors.length > 0) throw AppException.validation(errors);
  return wanted === undefined ? known : seen;
}

/** Whether the list sent differs from the active categories: a new one, one left out, or any value or place changed. */
function categoriesChange(
  wanted: readonly FeeCategoryUpdateDto[],
  current: readonly CategoryRow[],
): boolean {
  if (wanted.length !== current.length) return true;
  const byId = new Map(current.map((category) => [category.id, category]));
  return wanted.some((entry, index) => {
    const before = entry.id === undefined ? undefined : byId.get(entry.id);
    return (
      before === undefined ||
      before.category_name !== entry.categoryName.trim() ||
      toCents(before.amount) !== toCents(entry.amount) ||
      toCents(before.discount_amount) !== toCents(entry.discountAmount ?? '0.00') ||
      before.display_order !== (entry.displayOrder ?? index)
    );
  });
}

/** Whether the plan sent differs from the stored one. */
function planChanges(
  wanted: readonly { instalmentNo: number; dueDate: string }[],
  current: readonly PlanRow[],
): boolean {
  return (
    wanted.length !== current.length ||
    wanted.some(
      (entry, index) =>
        current[index]!.instalment_no !== entry.instalmentNo ||
        current[index]!.due_date !== entry.dueDate,
    )
  );
}

function byDisplayOrder(one: CategoryRow, other: CategoryRow): number {
  return one.display_order - other.display_order || (one.id < other.id ? -1 : 1);
}
