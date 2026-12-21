import { HttpStatus, Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { ResultCode } from '../../common/http/error-codes.js';
import { pageMeta, pageOffset, parseSort } from '../../common/pagination/pagination.js';
import { Clock } from '../../common/time/clock.js';
import { DatabaseService } from '../../platform/database/index.js';
import { ScopeService } from '../../platform/tenancy/index.js';
import {
  AcademicYearDirectory,
  ClassDirectory,
  SectionDirectory,
} from '../academic-setup/index.js';
import { FeeAccountRepository } from './fee-account.repository.js';
import { FeePeople } from './fee-people.js';
import {
  FEE_LIST_SORT_FIELDS,
  type FeeAccountQueryDto,
  type FeeSummaryQueryDto,
} from './fee-read.dto.js';
import {
  feeAccountResource,
  feeSummaryStudent,
  type FeeAccountResource,
  type FeeSummaryResource,
} from './fee-read.resource.js';
import { requireSectionOf } from './fee-section.js';

/**
 * FEE-06 and FEE-07 (API design 9.9, 10.19): what the fees of a class come to, and one student's Fees tab. Reads only:
 * every figure is the stored account's, and an instalment's status is worked out from today when it is read.
 */
@Injectable()
export class FeeReadService {
  constructor(
    private readonly database: DatabaseService,
    private readonly accounts: FeeAccountRepository,
    private readonly students: FeePeople,
    private readonly scope: ScopeService,
    private readonly years: AcademicYearDirectory,
    private readonly classes: ClassDirectory,
    private readonly sections: SectionDirectory,
    private readonly clock: Clock,
  ) {}

  /**
   * FEE-06: the tiles over the class or section, and one page of its active students with their own figures. The
   * count is of the active students; the sums (total fees, paid, pending) are of every open account of the class or
   * section, so what a student who left still owes stays in Pending. A student no structure bills has `account: null`
   * and adds nothing to the tiles.
   */
  async summary(
    principal: Principal,
    query: FeeSummaryQueryDto,
  ): Promise<ApiResult<FeeSummaryResource>> {
    const context = await this.scope.requireInstitution(principal, query.institutionId);
    const sort = parseSort(query.sort, FEE_LIST_SORT_FIELDS, [{ field: 'name', direction: 'asc' }]);
    const found = await this.database.transaction(context.tenant, async (tx) => {
      const yearId = await this.years.yearToRead(tx, context.institutionId, query.academicYearId);
      await this.classes.requireActive(tx, query.classId, context.institutionId, 'classId');
      if (query.sectionId !== undefined) {
        await requireSectionOf(
          this.sections,
          tx,
          query.sectionId,
          query.classId,
          context.institutionId,
        );
      }
      const active = await this.students.billable(tx, yearId, query.classId, query.sectionId);
      // A student who left, or finished the class, still owes what is unpaid: it stays in the tiles, and an Owner or
      // an Admin settles it from the student's Fees tab (concession or payment).
      const owing = await this.students.billable(tx, yearId, query.classId, query.sectionId, true);
      const totals = await this.accounts.totals(
        tx,
        owing.map((student) => student.studentEnrolmentId),
      );
      // A status narrows the list to the students whose account has it: Fees knows the accounts, People the students.
      const inEnrolmentIds =
        query.paymentStatus === undefined
          ? undefined
          : await this.accounts.enrolmentsWithStatus(
              tx,
              active.map((student) => student.studentEnrolmentId),
              query.paymentStatus,
            );
      const { rows, total } = await this.students.page(
        tx,
        {
          institutionId: context.institutionId,
          academicYearId: yearId,
          classId: query.classId,
          sectionId: query.sectionId,
          q: query.q,
          inEnrolmentIds,
        },
        sort,
        query.limit,
        pageOffset(query.page, query.limit),
      );
      const accounts = await this.accounts.openOfEnrolments(
        tx,
        rows.map((row) => row.studentEnrolmentId),
      );
      const names = await this.sections.names(
        tx,
        rows.flatMap((row) => (row.sectionId === null ? [] : [row.sectionId])),
      );
      return { active, totals, rows, total, accounts, names };
    });
    const byEnrolment = new Map(
      found.accounts.map((account) => [account.student_enrolment_id, account]),
    );
    return new ApiResult(
      {
        summary: {
          studentCount: found.active.length,
          totalFeesAmount: found.totals.total,
          paidAmount: found.totals.paid,
          pendingAmount: found.totals.pending,
          owingStudentCount: found.totals.owing,
        },
        students: found.rows.map((row) =>
          feeSummaryStudent(
            row,
            byEnrolment.get(row.studentEnrolmentId),
            (row.sectionId && found.names.get(row.sectionId)?.displayName) || null,
          ),
        ),
      },
      {
        status: HttpStatus.OK,
        code: ResultCode.OK,
        meta: pageMeta(query.page, query.limit, found.total),
      },
    );
  }

  /**
   * FEE-07: the Fees tab of a student for a year (the Institution's current one by default): the summary, the
   * breakdown, the instalments with their status today and the receipts. `meta.years` are the years to choose among
   * (a parent cannot read them from AY-01): those the student has an open account in, closed ones too, as a closed
   * year holds arrears, and the current one; they come with or without an account in the year asked for. 200 with
   * `data: null` and code `NO_FEE_STRUCTURE` when no structure bills the student in the year. A parent reads their own
   * child's only, without the concession note and the receipts' notes; a teacher is refused by the policy (403).
   */
  async accountOf(
    principal: Principal,
    studentId: string,
    query: FeeAccountQueryDto,
  ): Promise<ApiResult<FeeAccountResource | null>> {
    const context = await this.students.contextOf(principal, studentId);
    const today = this.clock.todayIst();
    const forParent = principal.roleCode === RoleCode.StudentParent;
    const found = await this.database.transaction(context.tenant, async (tx) => {
      const yearId = await this.years.yearToRead(tx, context.institutionId, query.academicYearId);
      const enrolmentId = await this.students.enrolmentIn(tx, studentId, yearId);
      const account = enrolmentId && (await this.accounts.openOf(tx, enrolmentId));
      const choices = await this.years.choicesAmong(
        tx,
        context.institutionId,
        await this.accounts.yearsOfEnrolments(tx, await this.students.enrolmentsOf(tx, studentId)),
      );
      if (!account) return { choices };
      return {
        choices,
        account,
        lines: await this.accounts.breakdown(tx, account.id),
        instalments: await this.accounts.instalments(tx, [account.id]),
        receipts: await this.accounts.receipts(tx, account.id),
      };
    });
    const meta = { years: found.choices };
    if (!found.account) {
      return new ApiResult(null, {
        status: HttpStatus.OK,
        code: ResultCode.NO_FEE_STRUCTURE,
        meta,
      });
    }
    return new ApiResult(
      feeAccountResource(
        found.account,
        found.lines,
        found.instalments,
        found.receipts,
        today,
        forParent,
      ),
      { status: HttpStatus.OK, code: ResultCode.OK, meta },
    );
  }
}
