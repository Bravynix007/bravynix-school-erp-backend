import { Injectable } from '@nestjs/common';
import { Clock } from '../../common/time/clock.js';
import type { Tx } from '../../platform/database/index.js';
import { GrantDirectory } from '../../platform/identity/index.js';
import {
  AnnouncementPeople,
  type AnnouncementReceiver,
  type AnnouncementStaff,
  type AnnouncementStudent,
} from '../announcements/index.js';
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

  async teacherUserIds(tx: Tx, institutionId: string): Promise<readonly string[]> {
    return this.staff.activeUserIds(tx, institutionId);
  }

  async adminUserIds(
    _tx: Tx,
    societyId: string,
    institutionId: string,
  ): Promise<readonly string[]> {
    return this.grants.adminIdsOf(societyId, institutionId);
  }

  async parentUserIds(tx: Tx, institutionId: string): Promise<readonly string[]> {
    return this.students.guardianUserIds(tx, institutionId, null);
  }

  async sectionReceivers(tx: Tx, sectionId: string): Promise<readonly AnnouncementReceiver[]> {
    return guardianReceiversOf(this.students, tx, sectionId, this.clock.todayIst());
  }

  async student(tx: Tx, studentId: string): Promise<AnnouncementStudent | undefined> {
    const student = await this.students.find(tx, studentId);
    if (!student || student.status !== 1) return undefined;
    const [placement, guardians] = await Promise.all([
      this.students.openPlacement(tx, studentId),
      this.students.guardians(tx, studentId),
    ]);
    return {
      institutionId: student.institution_id,
      sectionId: placement?.section_id ?? null,
      receivers: guardians.flatMap((guardian) =>
        guardian.user_id === null ? [] : [{ userId: guardian.user_id, studentId }],
      ),
    };
  }

  async staffMember(tx: Tx, staffMemberId: string): Promise<AnnouncementStaff | undefined> {
    const member = await this.staff.find(tx, staffMemberId);
    if (!member || member.status !== 1) return undefined;
    return { institutionId: member.home_institution_id, userId: member.user_id };
  }
}
