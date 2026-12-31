import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { BlockSection } from '../../common/auth/block-section.js';
import { RoleCode } from '../../common/auth/roles.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { GrantDirectory, type GuardedChild } from '../../platform/identity/index.js';
import { DatabaseService, type Tx } from '../../platform/database/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';

/**
 * Tenant scope for a parent (API design 5.4, 6.4): the child a request names, checked against the children the
 * caller guards, read afresh on every request so a link that ended, a child deactivated or a block lifted takes
 * effect on the next call. A child who is not the caller's is 404 and never admits the record exists (SDD 12.4);
 * a child whose Institution has its students blocked is 423 `SECTION_BLOCKED`, and a child blocked from the profile
 * is 403 `CHILD_ACCESS_BLOCKED` (DDD D-02), each on that child only: the siblings keep working.
 *
 * The result is the same shape as an Institution context, so the reads that serve both staff and parents run
 * unchanged. A child who has left and still owes is listed for the Fees tab only (`ofFees`, `ofFeesRecord`); every other
 * request about that child is 404. Its tenant names the one child (`childIds`) and no Institution, so only the policies written for a
 * parent's own child match.
 */
@Injectable()
export class ChildAccess {
  /** One principal object lives for one request, so this memoises per request. */
  private readonly children = new WeakMap<Principal, Promise<readonly GuardedChild[]>>();

  constructor(
    private readonly grants: GrantDirectory,
    private readonly database: DatabaseService,
  ) {}

  async of(principal: Principal, studentId: string): Promise<InstitutionContext> {
    return this.contextOf(principal, studentId, false);
  }

  /** The names and class of a child the parent may read (the refusals of `of`). */
  async namesOf(
    principal: Principal,
    studentId: string,
  ): Promise<{ firstName: string; lastName: string | null; className: string | null }> {
    await this.contextOf(principal, studentId, false);
    const child = (await this.guarded(principal)).find((found) => found.studentId === studentId)!;
    return { firstName: child.firstName, lastName: child.lastName, className: child.className };
  }

  /**
   * As `of`, for the Fees tab and the receipts only: a child who has left and still owes fees is one the parent reads here
   * (and nowhere else), read-only. It is the one door the other children's fees open through as well.
   */
  async ofFees(principal: Principal, studentId: string): Promise<InstitutionContext> {
    return this.contextOf(principal, studentId, true);
  }

  private async contextOf(
    principal: Principal,
    studentId: string,
    withLeft: boolean,
  ): Promise<InstitutionContext> {
    if (principal.roleCode !== RoleCode.StudentParent) throw AppException.forbidden();
    const child = (await this.guarded(principal)).find(
      (found) => found.studentId === studentId && (withLeft || !found.feesOnly),
    );
    if (!child) throw AppException.notFound();
    if (child.studentsBlocked) throw AppException.sectionBlocked(BlockSection.Students);
    if (child.childBlocked) throw AppException.forbidden(ErrorCode.CHILD_ACCESS_BLOCKED);
    return {
      institutionId: child.institutionId,
      societyId: child.societyId,
      tenant: {
        personId: principal.personId,
        roleCode: RoleCode.StudentParent,
        childIds: [studentId],
      },
    };
  }

  /**
   * The child a record belongs to, found among the children the caller guards: `find` runs with all of them in the
   * tenant, so row-level security shows it only those children's rows, and answers the child's ID or nothing (404).
   * The child is then checked as for `of`, so a blocked child still answers 403 and the tenant names that one child.
   */
  async ofRecord(
    principal: Principal,
    find: (tx: Tx) => Promise<string | undefined>,
  ): Promise<InstitutionContext> {
    return this.recordContext(principal, find, false);
  }

  /** As `ofRecord`, for a record of the fees: the children who have left and still owe are among those looked in. */
  async ofFeesRecord(
    principal: Principal,
    find: (tx: Tx) => Promise<string | undefined>,
  ): Promise<InstitutionContext> {
    return this.recordContext(principal, find, true);
  }

  private async recordContext(
    principal: Principal,
    find: (tx: Tx) => Promise<string | undefined>,
    withLeft: boolean,
  ): Promise<InstitutionContext> {
    if (principal.roleCode !== RoleCode.StudentParent) throw AppException.forbidden();
    const childIds = (await this.guarded(principal))
      .filter((child) => withLeft || !child.feesOnly)
      .map((child) => child.studentId);
    const studentId = await this.database.transaction(
      { personId: principal.personId, roleCode: RoleCode.StudentParent, childIds },
      find,
    );
    if (!studentId) throw AppException.notFound();
    return this.contextOf(principal, studentId, withLeft);
  }

  private guarded(principal: Principal): Promise<readonly GuardedChild[]> {
    let found = this.children.get(principal);
    if (!found) {
      found = this.grants.guardedChildren(principal.personId);
      this.children.set(principal, found);
    }
    return found;
  }
}
