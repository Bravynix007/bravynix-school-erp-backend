import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';
import type { Tx } from '../../platform/database/index.js';
import { ClassRepository } from './class.repository.js';

/**
 * What the Academic setup module tells other modules about classes. The `classes` table stays private to it
 * (SDD 9.3 rule 1). It reads under the caller's row-level security, so a class of an Institution the caller does not
 * reach is not found.
 */
@Injectable()
export class ClassDirectory {
  constructor(private readonly classes: ClassRepository) {}

  /**
   * The class must be one of this Institution (404 when it is not, or the caller cannot see it) and active (422
   * `REFERENCE_INACTIVE` on `field`).
   */
  async requireActive(
    tx: Tx,
    classId: string,
    institutionId: string,
    field: string,
  ): Promise<void> {
    const found = await this.classes.find(tx, classId);
    if (found?.institution_id !== institutionId) throw AppException.notFound();
    if (found.status === 0) throw AppException.referenceInactive(field);
  }

  /** The name the class is shown with; `undefined` when the caller cannot see it or it belongs to another Institution. */
  async displayNameOf(tx: Tx, classId: string, institutionId: string): Promise<string | undefined> {
    const found = await this.classes.find(tx, classId);
    return found?.institution_id === institutionId ? found.display_name : undefined;
  }

  /**
   * Whether this class is the last one the Institution runs, so a student leaving it has completed school there
   * (DDD 9.6, outcome 4); `undefined` when the caller cannot see the class or it belongs to another Institution.
   */
  async isLast(tx: Tx, classId: string, institutionId: string): Promise<boolean | undefined> {
    const found = await this.classes.isLast(tx, classId);
    return found?.institutionId === institutionId ? found.isLast : undefined;
  }

  /**
   * Whether `classId` comes before `otherClassId` in the order of the predefined classes (two classes of one
   * predefined class, such as the streams of a year, are neither before the other); `undefined` when the caller cannot
   * see either class or one belongs to another Institution.
   */
  async isBelow(
    tx: Tx,
    classId: string,
    otherClassId: string,
    institutionId: string,
  ): Promise<boolean | undefined> {
    const orders = await this.classes.orders(tx, [classId, otherClassId]);
    const one = orders.get(classId);
    const other = orders.get(otherClassId);
    if (one?.institutionId !== institutionId || other?.institutionId !== institutionId) {
      return undefined;
    }
    return one.order < other.order;
  }

  /**
   * The active classes made from these predefined classes, across the Institutions the caller reaches: what a holiday
   * "up to 8th Grade" covers in each of them. Empty for no predefined classes.
   */
  async ofPredefined(tx: Tx, predefinedClassIds: readonly string[]): Promise<ReadonlySet<string>> {
    return new Set(await this.classes.idsOfPredefined(tx, predefinedClassIds));
  }

  /**
   * `ofPredefined` asked the other way round: the predefined class each of these active classes is made from, so that
   * many limits are checked against a few classes with one read.
   */
  predefinedOf(tx: Tx, classIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    return this.classes.predefinedIdsOf(tx, classIds);
  }
}
