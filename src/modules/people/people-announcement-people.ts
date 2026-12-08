import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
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
    return this.staff.activeUserIds(tx, institutionId, true);
  }

  async adminUserIds(tx: Tx, societyId: string, institutionId: string): Promise<readonly string[]> {
    const [admins, staffBlocked, ownersBlocked] = await Promise.all([
      this.grants.adminsOf(societyId, institutionId),
      sectionBlocked(tx, societyId, institutionId, STAFF_SECTION),
      sectionBlocked(tx, societyId, null, OWNERS_SECTION),
    ]);
    return admins
      .filter((admin) => !(admin.roleCode === 2 ? ownersBlocked : staffBlocked))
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
      (await sectionBlocked(tx, member.society_id, member.home_institution_id, STAFF_SECTION));
    return { institutionId: member.home_institution_id, userId: blocked ? null : member.user_id };
  }
}

/** The blocks of people (DDD 9.3): 1 a Society's Owners, 2 an Institution's staff, 3 its students. */
const OWNERS_SECTION = 1;
const STAFF_SECTION = 2;

/** Whether a section is blocked now: the blocks are not readable by the caller's tenant, so a definer function answers. */
async function sectionBlocked(
  tx: Tx,
  societyId: string,
  institutionId: string | null,
  section: number,
): Promise<boolean> {
  const { rows } = await sql<{
    blocked: boolean;
  }>`select app_section_blocked(${societyId}::uuid, ${institutionId}::uuid, ${section}::smallint) as blocked`.execute(
    tx,
  );
  return rows[0]?.blocked === true;
}
