import { Injectable, Logger } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { addDays } from '../../common/time/calendar-days.js';
import { Clock, toIstDate } from '../../common/time/clock.js';
import { ChildContexts } from '../../platform/tenancy/index.js';
import { DiaryService } from '../diary/index.js';
import { EventService } from '../events/index.js';
import { ExamService, StudentResultService } from '../exams/index.js';
import { FeeReadService } from '../fees/index.js';
import { StudentCalendarService } from '../attendance/index.js';
import { AchievementService } from '../people/index.js';
import { TimetableEntryService } from '../timetable/index.js';
import { scrub } from './child-summary.rules.js';
import type {
  AttendanceFacts,
  ChildFacts,
  EventFacts,
  ExamFacts,
  FeeFacts,
  HomeworkFacts,
  ResultFacts,
  StarFacts,
  TimetableDayFacts,
} from './child-facts.js';

/** How many published results, diary days, events and stars the summary carries. */
const RESULTS = 3;
const DIARY_DAYS = 3;
const EVENT_DAYS = 30;
const EVENTS = 5;
const STARS = 3;

/**
 * Reads the class and the seven sources of one child for the assistant (PRD 7.15, SDD 13.6) through the same services the parent's
 * own screens use, so a parent can ask about nothing they could not open: 404 for a child that is not theirs, 423 for a
 * blocked Institution, 403 `CHILD_ACCESS_BLOCKED` for a blocked child. A source that fails to read is `null` in the
 * facts, never an error: the answer then says it is not available (a half-built summary beats no answer).
 */
@Injectable()
export class ChildSummaryService {
  private readonly log = new Logger(ChildSummaryService.name);

  constructor(
    private readonly children: ChildContexts,
    private readonly calendar: StudentCalendarService,
    private readonly results: StudentResultService,
    private readonly exams: ExamService,
    private readonly diary: DiaryService,
    private readonly fees: FeeReadService,
    private readonly timetable: TimetableEntryService,
    private readonly events: EventService,
    private readonly achievements: AchievementService,
    private readonly clock: Clock,
  ) {}

  async factsOf(principal: Principal, studentId: string): Promise<ChildFacts> {
    await this.children.of(principal, studentId);
    const { firstName, lastName, className } = await this.children.namesOf(principal, studentId);
    const names = [firstName, ...(lastName === null ? [] : [lastName])];
    const today = this.clock.todayIst();
    const [attendance, results, upcomingExams, homework, fees, timetable, events, stars] =
      await Promise.all([
        this.read('attendance', () => this.attendance(principal, studentId, today)),
        this.read('results', () => this.publishedResults(principal, studentId)),
        this.read('exams', () => this.upcoming(principal, studentId, today)),
        this.read('homework', () => this.homeworkOf(principal, studentId, today, names)),
        this.read('fees', () => this.feesOf(principal, studentId)),
        this.read('timetable', () => this.week(principal, studentId)),
        this.read('events', () => this.comingEvents(principal, studentId, today, names)),
        this.read('stars', () => this.starsOf(principal, studentId)),
      ]);
    return {
      today,
      className: className === null ? null : scrub(className, names),
      attendance,
      results,
      upcomingExams,
      homework,
      fees,
      timetable,
      events,
      stars,
    };
  }

  private async read<T>(source: string, load: () => Promise<T>): Promise<T | null> {
    try {
      return await load();
    } catch (error) {
      this.log.warn(
        `The ${source} of a child could not be read for the assistant: ${String(error)}`,
      );
      return null;
    }
  }

  private async attendance(
    principal: Principal,
    studentId: string,
    today: string,
  ): Promise<AttendanceFacts> {
    const month = today.slice(0, 7);
    const calendar = await this.calendar.month(principal, studentId, { month });
    return {
      todayStatus: calendar.days.find((day) => day.date === today)?.dayStatus ?? 'not_marked',
      month,
      monthPercentage: calendar.summary.attendancePercentage,
      yearPercentage: calendar.yearToDate.attendancePercentage,
      absentDaysThisMonth: calendar.summary.absentDays,
    };
  }

  private async publishedResults(principal: Principal, studentId: string): Promise<ResultFacts[]> {
    const { results } = await this.results.read(principal, studentId, {});
    return results
      .filter((card) => card.publishedAt !== null)
      .slice(-RESULTS)
      .toReversed()
      .map((card) => ({
        exam: card.exam.name,
        obtained: card.totalObtained,
        max: card.totalMax,
        percentage: card.percentage,
        grade: card.gradeName,
        passed: card.isPassed,
        subjects: card.subjects.map((s) => ({
          subject: s.subject,
          obtained: s.obtainedMarks,
          max: s.maxMarks,
          absent: s.isAbsent,
        })),
      }));
  }

  private async upcoming(
    principal: Principal,
    studentId: string,
    today: string,
  ): Promise<ExamFacts[]> {
    const { data } = await this.exams.list(principal, { studentId });
    return data
      .filter((exam) => exam.datesheetPublishedAt !== null && exam.endDate >= today)
      .toSorted((a, b) => a.startDate.localeCompare(b.startDate))
      .map((exam) => ({ name: exam.name, startDate: exam.startDate, endDate: exam.endDate }));
  }

  private async homeworkOf(
    principal: Principal,
    studentId: string,
    today: string,
    names: readonly string[],
  ): Promise<HomeworkFacts[]> {
    const days = Array.from({ length: DIARY_DAYS }, (_, back) => addDays(today, -back));
    const perDay = await Promise.all(
      days.map((date) => this.diary.list(principal, { studentId, date })),
    );
    return perDay.flatMap((list) =>
      list.data.map((entry) => ({
        date: entry.diaryDate,
        subject: entry.subject.name,
        description: scrub(entry.description, names),
      })),
    );
  }

  private async feesOf(principal: Principal, studentId: string): Promise<FeeFacts> {
    const { data: account } = await this.fees.accountOf(principal, studentId, {});
    if (account === null) {
      return {
        billed: false,
        totalPayable: '0.00',
        paid: '0.00',
        balance: '0.00',
        instalments: [],
      };
    }
    return {
      billed: true,
      totalPayable: account.summary.totalPayableAmount,
      paid: account.summary.paidAmount,
      balance: account.summary.balanceAmount,
      instalments: account.instalments.map((i) => ({
        no: i.instalmentNo,
        dueDate: i.dueDate,
        amountDue: i.amountDue,
        status: i.status,
      })),
    };
  }

  private async week(principal: Principal, studentId: string): Promise<TimetableDayFacts[]> {
    const { data } = await this.timetable.list(principal, { studentId });
    const days = new Map<number, TimetableDayFacts>();
    for (const entry of data.toSorted(
      (a, b) =>
        a.dayOfWeek - b.dayOfWeek || a.timeSlot.startTime.localeCompare(b.timeSlot.startTime),
    )) {
      if (entry.isBreak || entry.subject === null) continue;
      const day = days.get(entry.dayOfWeek) ?? { dayOfWeek: entry.dayOfWeek, periods: [] };
      day.periods.push({
        start: entry.timeSlot.startTime,
        end: entry.timeSlot.endTime,
        subject: entry.subject.name,
      });
      days.set(entry.dayOfWeek, day);
    }
    return [...days.values()];
  }

  private async comingEvents(
    principal: Principal,
    studentId: string,
    today: string,
    names: readonly string[],
  ): Promise<EventFacts[]> {
    const { data } = await this.events.list(principal, {
      studentId,
      from: today,
      to: addDays(today, EVENT_DAYS),
    });
    return data.slice(0, EVENTS).map((event) => ({
      title: scrub(event.title, names, 80),
      startDate: event.startDate,
      endDate: event.endDate,
      holiday: event.isHoliday,
    }));
  }

  private async starsOf(principal: Principal, studentId: string): Promise<StarFacts> {
    const { stars, achievements } = await this.achievements.list(principal, studentId, {});
    return {
      ...stars,
      recent: achievements
        .slice(0, STARS)
        .map((star) => ({ tier: star.tier, date: toIstDate(new Date(star.createdAt)) })),
    };
  }
}
