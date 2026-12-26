import { Injectable } from '@nestjs/common';
import type { Tx } from '../../platform/database/index.js';
import { GrantDirectory } from '../../platform/identity/index.js';
import { ClassDirectory } from '../academic-setup/index.js';
import { EventPeople, type ClassPlace, type Days, type HolidayReach } from '../events/index.js';
import { StaffRepository } from './staff.repository.js';
import { StudentRepository, type PlacementFilter } from './student.repository.js';

/** What People tells Events (`EventPeople`): the staff and the parents of an audience, and where a child sat. */
@Injectable()
export class PeopleEventPeople extends EventPeople {
  constructor(
    private readonly grants: GrantDirectory,
    private readonly staff: StaffRepository,
    private readonly students: StudentRepository,
    private readonly classes: ClassDirectory,
  ) {
    super();
  }

  async staffUserIds(
    tx: Tx,
    societyId: string,
    institutionId: string | null,
  ): Promise<readonly string[]> {
    const [admins, staff] = await Promise.all([
      this.grants.adminIdsOf(societyId, institutionId, tx),
      this.staff.activeUserIds(tx, institutionId),
    ]);
    return [...new Set([...admins, ...staff])];
  }

  async parentUserIds(
    tx: Tx,
    institutionId: string | null,
    predefinedClassIds: readonly string[],
    days: Days,
  ): Promise<readonly string[]> {
    const placed = await this.placedIn(tx, predefinedClassIds, days);
    return this.students.guardianUserIds(tx, institutionId, placed);
  }

  async parentsLosingHoliday(
    tx: Tx,
    before: HolidayReach,
    after: HolidayReach | null,
  ): Promise<readonly string[]> {
    const was = await this.placedIn(tx, before.predefinedClassIds, before.days);
    const stillOff =
      after === null
        ? null
        : {
            institutionId: after.institutionId,
            placed: await this.placedIn(tx, after.predefinedClassIds, after.days),
          };
    return this.students.guardianUserIds(tx, before.institutionId, was, false, stillOff);
  }

  childPlaces(tx: Tx, studentId: string, days: Days): Promise<readonly ClassPlace[]> {
    return this.students.placementSpans(tx, studentId, days.from, days.to);
  }

  /** The placements that put a student in these predefined classes on the days; null for every student. */
  private async placedIn(
    tx: Tx,
    predefinedClassIds: readonly string[],
    days: Days,
  ): Promise<PlacementFilter | null> {
    return predefinedClassIds.length === 0
      ? null
      : { classIds: await this.classes.ofPredefined(tx, predefinedClassIds), ...days };
  }
}
