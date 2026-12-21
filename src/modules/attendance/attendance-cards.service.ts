import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { Clock } from '../../common/time/clock.js';
import { DatabaseService } from '../../platform/database/index.js';
import { ScopeService } from '../../platform/tenancy/index.js';
import { StaffDirectory, TeachingStaff } from '../academic-setup/index.js';
import { AttendanceRepository } from './attendance.repository.js';
import { AttendanceService } from './attendance.service.js';
import {
  weekAttendanceCard,
  weekCardStart,
  type WeekAttendanceCard,
} from './attendance-week.rules.js';
import { AttendanceStatus } from './attendance.rules.js';
import type { DayStatus, RecentDay } from './attendance-calendar.rules.js';
import { StudentCalendarService } from './student-calendar.service.js';

/** The attendance card of a class teacher: how the section they lead stands today (API design 10.27). */
export interface ClassAttendanceCard {
  section: { id: string; name: string; className: string };
  date: string;
  isHoliday: boolean;
  holidayTitle: string | null;
  rosterCount: number;
  /** Students on the roll who are Present; everyone until a session is submitted. */
  presentCount: number;
  isSubmitted: boolean;
  /** Whether the Mark button is offered now. */
  canMark: boolean;
}

/** The attendance card of a student: today, and the month so far (API design 10.27). */
export interface StudentAttendanceCard {
  date: string;
  todayStatus: DayStatus;
  holidayTitle: string | null;
  month: string;
  /** Present and Late count as attended, Half day as half, over the days marked this month; `null` when none was. */
  monthPercentage: number | null;
  /** The last 14 days with a mark or a holiday, oldest first; empty when today is outside the academic year. */
  recentDays: RecentDay[];
}

/** How many days the parent's strip shows. */
const STRIP_DAYS = 14;

/**
 * HOME-01 (API design 10.27): the attendance cards of the home screen, told from what ATT-01 and ATT-07 already answer, so
 * they follow the same rules of who may read what.
 */
@Injectable()
export class AttendanceCards {
  constructor(
    private readonly database: DatabaseService,
    private readonly scope: ScopeService,
    private readonly teaching: TeachingStaff,
    private readonly staff: StaffDirectory,
    private readonly attendance: AttendanceService,
    private readonly calendar: StudentCalendarService,
    private readonly registers: AttendanceRepository,
    private readonly clock: Clock,
  ) {}

  /**
   * The section the teacher leads at their home Institution, today; `null` for a teacher who leads none (a teacher of
   * subjects, or one at an Institution that is not their home).
   */
  async ofClassTeacher(
    principal: Principal,
    institutionId: string,
  ): Promise<ClassAttendanceCard | null> {
    const context = await this.scope.requireInstitution(principal, institutionId);
    const sectionId = await this.database.transaction(context.tenant, async (tx) => {
      const own = await this.staff.ownRecord(tx, principal.personId);
      if (own?.homeInstitutionId !== institutionId) return null;
      const sectionIds = [
        ...(await this.teaching.ownSectionIds(tx, principal.personId, institutionId)),
      ];
      const leaders = await this.teaching.classTeachers(tx, institutionId, sectionIds);
      return (
        sectionIds.toSorted().find((id) => leaders.get(id)?.staffMemberId === own.staffMemberId) ??
        null
      );
    });
    if (sectionId === null) return null;
    const date = this.clock.todayIst();
    const roster = await this.attendance.rosterOf(principal, { sectionId, date });
    return {
      section: {
        id: roster.section.id,
        name: roster.section.displayName,
        className: roster.section.className,
      },
      date,
      isHoliday: roster.isHoliday,
      holidayTitle: roster.holidayTitle,
      rosterCount: roster.students.length,
      presentCount: roster.students.filter(
        (student) => student.attendanceStatus === AttendanceStatus.Present,
      ).length,
      isSubmitted: roster.existingSession !== null,
      canMark: roster.canMark,
    };
  }

  /**
   * How the Institution attended over the last seven days, and against the seven before: the card of an Owner and an
   * Admin. 404 for an Institution the caller does not reach.
   */
  async ofInstitutionWeek(
    principal: Principal,
    institutionId: string,
  ): Promise<WeekAttendanceCard> {
    const context = await this.scope.requireInstitution(principal, institutionId);
    const today = this.clock.todayIst();
    const totals = await this.database.transaction(context.tenant, (tx) =>
      this.registers.dayTotals(tx, institutionId, weekCardStart(today), today),
    );
    return weekAttendanceCard(totals, today);
  }

  /** The child today and this month; `null` while the month is outside the academic year (a holiday between years). */
  async ofStudent(principal: Principal, studentId: string): Promise<StudentAttendanceCard | null> {
    const date = this.clock.todayIst();
    const month = date.slice(0, 7);
    try {
      const calendar = await this.calendar.month(principal, studentId, { month });
      const today = calendar.days.find((day) => day.date === date);
      return {
        date,
        todayStatus: today?.dayStatus ?? 'not_marked',
        holidayTitle: today?.holidayTitle ?? null,
        month,
        monthPercentage: calendar.summary.attendancePercentage,
        recentDays: await this.recentOf(principal, studentId),
      };
    } catch (error) {
      if (error instanceof AppException && error.code === ErrorCode.OUTSIDE_ACADEMIC_YEAR) {
        return null;
      }
      throw error;
    }
  }

  /** The strip of recent days; none while today is outside the academic year (the month can still reach into it). */
  private async recentOf(principal: Principal, studentId: string): Promise<RecentDay[]> {
    try {
      return await this.calendar.recentDays(principal, studentId, STRIP_DAYS);
    } catch (error) {
      if (error instanceof AppException && error.code === ErrorCode.OUTSIDE_ACADEMIC_YEAR)
        return [];
      throw error;
    }
  }
}
