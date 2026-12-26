import { Injectable } from '@nestjs/common';
import { eachDay } from '../../common/time/calendar-days.js';
import type { Tx } from '../../platform/database/index.js';
import { ClassDirectory } from '../academic-setup/index.js';
import type { ClassPlace } from './event-people.js';
import { EventRepository } from './event.repository.js';

/** A holiday that keeps a class at home on a day. */
export interface ClassHoliday {
  eventId: string;
  title: string;
}

/**
 * What Events tells other modules about holidays (PRD 7.12): whether a class has the day off. A holiday for students
 * covers a class when it names no class, or when the class is made from one of the predefined classes it names
 * ("Holiday up to 8th Grade"). The events stay private to this module (SDD 9.3 rule 1). It reads under the caller's
 * row-level security, in the caller's transaction.
 */
@Injectable()
export class HolidayCalendar {
  constructor(
    private readonly events: EventRepository,
    private readonly classes: ClassDirectory,
  ) {}

  /** The holiday that covers this class of the Institution on the date, the earliest one, or `undefined` for a school day. */
  async forClass(
    tx: Tx,
    institutionId: string,
    classId: string,
    date: string,
  ): Promise<ClassHoliday | undefined> {
    const holidays = await this.events.holidaysForStudentsBetween(tx, institutionId, date, date);
    return (await this.coveringClass(tx, holidays, classId))[0];
  }

  /**
   * The title of the holiday that keeps this class of the Institution at home on each day from `from` to `to` that has
   * one (the earliest holiday of a day, as `forClass` answers), by date.
   */
  async between(
    tx: Tx,
    institutionId: string,
    classId: string,
    from: string,
    to: string,
  ): Promise<ReadonlyMap<string, string>> {
    const holidays = await this.events.holidaysForStudentsBetween(tx, institutionId, from, to);
    const days = new Map<string, string>();
    for (const holiday of await this.coveringClass(tx, holidays, classId)) {
      const row = holidays.find((candidate) => candidate.id === holiday.eventId)!;
      for (const day of eachDay(
        row.start_date > from ? row.start_date : from,
        row.end_date < to ? row.end_date : to,
      )) {
        if (!days.has(day)) days.set(day, holiday.title);
      }
    }
    return days;
  }

  /**
   * Of these events, those that are for a child who sat as `places` say, in the order given. A holiday limited to
   * classes is for the child only when one of its days finds them in one of those classes; every other event is for
   * every child. `limits` are the predefined classes of the events that name some.
   */
  async forPlaces<T extends { id: string; start_date: string; end_date: string }>(
    tx: Tx,
    events: readonly T[],
    limits: ReadonlyMap<string, readonly string[]>,
    places: readonly ClassPlace[],
  ): Promise<T[]> {
    const applying: T[] = [];
    for (const event of events) {
      const classIds = places
        .filter(
          (place) =>
            place.startDate <= event.end_date &&
            (place.endDate === null || place.endDate >= event.start_date),
        )
        .map((place) => place.classId);
      if (await this.covers(tx, limits.get(event.id) ?? [], classIds)) applying.push(event);
    }
    return applying;
  }

  /** Whether a holiday limited to these predefined classes (none is every class) keeps one of `classIds` at home. */
  private async covers(
    tx: Tx,
    predefined: readonly string[],
    classIds: readonly string[],
  ): Promise<boolean> {
    if (predefined.length === 0) return true;
    const covered = await this.classes.ofPredefined(tx, predefined);
    return classIds.some((classId) => covered.has(classId));
  }

  /** The holidays that cover the class, in the order given. */
  private async coveringClass(
    tx: Tx,
    holidays: readonly { id: string; title: string }[],
    classId: string,
  ): Promise<ClassHoliday[]> {
    if (holidays.length === 0) return [];
    const limits = await this.events.classesOf(
      tx,
      holidays.map((holiday) => holiday.id),
    );
    const covering: ClassHoliday[] = [];
    for (const holiday of holidays) {
      if (await this.covers(tx, limits.get(holiday.id) ?? [], [classId])) {
        covering.push({ eventId: holiday.id, title: holiday.title });
      }
    }
    return covering;
  }
}
