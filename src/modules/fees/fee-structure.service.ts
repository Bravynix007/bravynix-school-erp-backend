import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { authorIdsOf } from '../../common/http/author-stamps.js';
import { ErrorCode, ResultCode } from '../../common/http/error-codes.js';
import { newId } from '../../common/ids/ids.js';
import { fromCents } from '../../common/money/money.js';
import { AuditService } from '../../platform/audit/index.js';
import { DatabaseService, insertStamp, type Tx } from '../../platform/database/index.js';
import { PersonDirectory } from '../../platform/identity/index.js';
import { ScopeService, type InstitutionContext } from '../../platform/tenancy/index.js';
import {
  AcademicYearDirectory,
  ClassDirectory,
  SectionDirectory,
} from '../academic-setup/index.js';
import { feeStructureAuditView } from './fee-structure.audit.js';
import type { CreateFeeStructureDto, GetFeeStructureQueryDto } from './fee-structure.dto.js';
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

function byDisplayOrder(one: CategoryRow, other: CategoryRow): number {
  return one.display_order - other.display_order || (one.id < other.id ? -1 : 1);
}
