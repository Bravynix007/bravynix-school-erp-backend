import { Injectable } from '@nestjs/common';
import { BlockSection } from '../../common/auth/block-section.js';
import { RoleCode } from '../../common/auth/roles.js';
import { Clock } from '../../common/time/clock.js';
import type { Tx } from '../../platform/database/index.js';
import { GrantDirectory } from '../../platform/identity/index.js';
import {
  AnnouncementPeople,
  type AnnouncementReceiver,
  type AnnouncementStaff,
  type AnnouncementStudent,
} from '../announcements/index.js';
import { sectionBlocked } from './section-blocks.js';
import { guardianReceiversOf } from './section-guardians.js';
import { StaffRepository } from './staff.repository.js';
import { StudentRepository } from './student.repository.js';

/** What People tells Announcements (`AnnouncementPeople`): the staff, the parents and the students of an audience. */
@Injectable()
export class PeopleAnnouncementPeople extends AnnouncementPeople {
  constructor(
    private readonly grants: GrantDirectory,
    private readonly staff: StaffRepository,
    private readonly students: StudentRepository,
    private readonly clock: Clock,
  ) {
    super();
  }

  async ownerUserIds(tx: Tx, societyId: string): Promise<readonly string[]> {
    if (await sectionBlocked(tx, { societyId, institutionId: null }, BlockSection.Owners))
      return [];
    const admins = await this.grants.adminsOf(societyId, null, tx);
    return admins
      .filter((admin) => admin.roleCode === RoleCode.SocietyOwner)
      .map((admin) => admin.userId);
  }

  async teacherUserIds(tx: Tx, institutionId: string): Promise<readonly string[]> {
    return this.staff.activeUserIds(tx, institutionId, true);
  }

  /**
   * The Owners and the Institution's Admins who can use the app: an Owner unless the Society's Owners section is
   * blocked, an Admin unless the Institution's staff section is, or the staff record their grant is tied to is.
   * (An Owner who is also an Admin is told as an Owner.)
   */
  async adminUserIds(tx: Tx, societyId: string, institutionId: string): Promise<readonly string[]> {
    const [admins, staffBlocked, ownersBlocked] = await Promise.all([
      this.grants.adminsOf(societyId, institutionId, tx),
      sectionBlocked(tx, { societyId, institutionId }, BlockSection.Staff),
      sectionBlocked(tx, { societyId, institutionId: null }, BlockSection.Owners),
    ]);
    const blockedRecords = await this.staff.blockedIds(
      tx,
      admins.flatMap((admin) =>
        admin.roleCode === RoleCode.InstitutionAdmin && admin.staffMemberId !== null
          ? [admin.staffMemberId]
          : [],
      ),
    );
    return admins
      .filter((admin) =>
        admin.roleCode === RoleCode.SocietyOwner
          ? !ownersBlocked
          : !staffBlocked &&
            !(admin.staffMemberId !== null && blockedRecords.has(admin.staffMemberId)),
      )
      .map((admin) => admin.userId);
  }

  async parentUserIds(tx: Tx, institutionId: string): Promise<readonly string[]> {
    return this.students.guardianUserIds(tx, institutionId, null, true);
  }

  async sectionReceivers(tx: Tx, sectionId: string): Promise<readonly AnnouncementReceiver[]> {
    const receivers = await guardianReceiversOf(
      this.students,
      tx,
      sectionId,
      this.clock.todayIst(),
    );
    const blocked = await this.students.unreachableIds(tx, [
      ...new Set(receivers.map((receiver) => receiver.studentId)),
    ]);
    return receivers.filter((receiver) => !blocked.has(receiver.studentId));
  }

  async student(tx: Tx, studentId: string): Promise<AnnouncementStudent | undefined> {
    const student = await this.students.find(tx, studentId);
    if (!student || student.status !== 1) return undefined;
    const [placement, guardians] = await Promise.all([
      this.students.openPlacement(tx, studentId),
      this.students.guardians(tx, studentId),
    ]);
    const unreachable = (await this.students.unreachableIds(tx, [studentId])).has(studentId);
    return {
      institutionId: student.institution_id,
      sectionId: placement?.section_id ?? null,
      receivers: unreachable
        ? []
        : guardians.flatMap((guardian) =>
            guardian.user_id === null ? [] : [{ userId: guardian.user_id, studentId }],
          ),
    };
  }

  async staffMember(tx: Tx, staffMemberId: string): Promise<AnnouncementStaff | undefined> {
    const member = await this.staff.find(tx, staffMemberId);
    if (!member || member.status !== 1) return undefined;
    const blocked =
      member.access_blocked_at !== null ||
      (await sectionBlocked(
        tx,
        { societyId: member.society_id, institutionId: member.home_institution_id },
        BlockSection.Staff,
      ));
    return { institutionId: member.home_institution_id, userId: blocked ? null : member.user_id };
  }
}
