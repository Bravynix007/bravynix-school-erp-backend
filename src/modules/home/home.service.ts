import { Injectable, Logger } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode, RoleName } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { Clock } from '../../common/time/clock.js';
import { addDays } from '../../common/time/calendar-days.js';
import { NotificationsService } from '../../platform/notifications/index.js';
import { PersonDirectory } from '../../platform/identity/index.js';
import { DatabaseService } from '../../platform/database/index.js';
import {
  ChildContexts,
  LogoFiles,
  ScopeService,
  type InstitutionContext,
} from '../../platform/tenancy/index.js';
import { AdBannerService } from '../ads/index.js';
import { EnquiryService } from '../admissions/index.js';
import { AttendanceCards } from '../attendance/index.js';
import { DiaryService } from '../diary/index.js';
import { EventService, type EventResource } from '../events/index.js';
import { FeeSnapshot } from '../fees/index.js';
import { RecentResultsService, StudentResultService } from '../exams/index.js';
import { HomeCounts } from '../people/index.js';
import { TimetableEntryService } from '../timetable/index.js';
import type { HomeQueryDto } from './home.dto.js';
import {
  CardName,
  DIARY_NOTES,
  EVENTS_AHEAD_DAYS,
  RECENT_MARKS,
  UPCOMING_EVENTS,
  diaryCard,
  diaryLessons,
  homeQueryErrors,
  runCards,
  todaysLessons,
} from './home.rules.js';
import type { HomeResource } from './home.resource.js';

type Cards = Record<string, () => Promise<unknown>>;

/** Computes a card's work once, however many cards read it. */
function once<T>(work: () => Promise<T>): () => Promise<T> {
  let started: Promise<T> | undefined;
  return () => (started ??= work());
}

/**
 * HOME-01 (API design 10.27, PRD 6.1): every card of the home screen in one answer, for the active role. The cards
 * are read through the modules that own them, so each follows the rules of its own endpoints; they are computed at
 * once and each on its own, and a card that cannot be computed is `null` and named in `meta.failedCards` while the
 * rest still load.
 */
@Injectable()
export class HomeService {
  private readonly logger = new Logger(HomeService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly scope: ScopeService,
    private readonly children: ChildContexts,
    private readonly logos: LogoFiles,
    private readonly people: PersonDirectory,
    private readonly notifications: NotificationsService,
    private readonly banners: AdBannerService,
    private readonly events: EventService,
    private readonly counts: HomeCounts,
    private readonly enquiries: EnquiryService,
    private readonly feeSnapshot: FeeSnapshot,
    private readonly timetable: TimetableEntryService,
    private readonly attendance: AttendanceCards,
    private readonly diary: DiaryService,
    private readonly results: StudentResultService,
    private readonly recentResults: RecentResultsService,
    private readonly clock: Clock,
  ) {}

  async read(principal: Principal, query: HomeQueryDto): Promise<ApiResult<HomeResource>> {
    const role = principal.roleCode;
    const errors = homeQueryErrors(role, query);
    if (errors.length > 0) throw AppException.validation(errors);
    const today = this.clock.todayIst();
    // Whose screen it is, checked once and before any card: 404 for an Institution or a child out of reach, 403 for a blocked one.
    const context =
      role === RoleCode.StudentParent
        ? await this.children.of(principal, query.studentId!)
        : await this.scope.requireInstitution(principal, query.institutionId!);
    const upcoming = once(() => this.upcomingEvents(principal, query, today));
    const cards: Cards = {
      [CardName.greeting]: () => this.greeting(principal, context, today),
      [CardName.unreadCount]: async () => (await this.notifications.unreadCount(principal)).count,
      [CardName.banners]: () => this.banners.carousel(principal, context),
      [CardName.upcomingEvents]: async () => (await upcoming()).slice(0, UPCOMING_EVENTS),
      ...(role === RoleCode.StudentParent
        ? this.parentCards(principal, query.studentId!, today)
        : role === RoleCode.TeacherStaff
          ? this.teacherCards(principal, query.institutionId!, today)
          : this.adminCards(principal, query.institutionId!, upcoming)),
    };
    const { values, failed } = await runCards(cards, (card, error) =>
      this.logger.error({ err: error, card }, 'A home card could not be computed'),
    );
    return new ApiResult(values as unknown as HomeResource, {
      meta: { failedCards: failed },
    });
  }

  /** The school's logo is the Institution's, or its Society's while the Institution has none. */
  private async greeting(principal: Principal, context: InstitutionContext, today: string) {
    const [firstName, logos] = await Promise.all([
      this.people.firstNameOf(principal.personId),
      this.database.transaction(context.tenant, (tx) =>
        this.logos.logoUrls(tx, [context.institutionId, context.societyId]),
      ),
    ]);
    return {
      firstName,
      roleName: RoleName[principal.roleCode!],
      date: today,
      logoUrl: logos.get(context.institutionId) ?? logos.get(context.societyId) ?? null,
    };
  }

  /** The events with a day in the next year, not holidays, earliest first. */
  private async upcomingEvents(
    principal: Principal,
    query: HomeQueryDto,
    today: string,
  ): Promise<EventResource[]> {
    const found = await this.events.list(principal, {
      from: today,
      to: addDays(today, EVENTS_AHEAD_DAYS),
      ...(query.studentId === undefined
        ? { institutionId: query.institutionId }
        : { studentId: query.studentId }),
    });
    return found.data.filter((event) => !event.isHoliday);
  }

  /** The Owner's and the Admin's cards: four tiles, what to follow up, the latest admissions and the four charts. */
  private adminCards(
    principal: Principal,
    institutionId: string,
    upcoming: () => Promise<EventResource[]>,
  ): Cards {
    const overview = once(() => this.enquiries.overview(principal, institutionId));
    const counts = once(() => this.counts.of(principal, institutionId));
    return {
      [CardName.tiles]: async () => {
        const [people, admissions, events] = await Promise.all([counts(), overview(), upcoming()]);
        return {
          totalStudents: people.totalStudents,
          teachersAndStaff: people.teachersAndStaff,
          pendingAdmissions: admissions.pendingCount,
          upcomingEvents: events.length,
        };
      },
      [CardName.actionRequired]: async () => (await overview()).actionRequired,
      [CardName.recentAdmissions]: async () => (await overview()).recent,
      [CardName.studentTrend]: () => this.counts.studentTrend(principal, institutionId),
      [CardName.weekAttendance]: () => this.attendance.ofInstitutionWeek(principal, institutionId),
      [CardName.admissionsSplit]: () => this.enquiries.split(principal, institutionId),
      [CardName.feesSnapshot]: () => this.feeSnapshot.ofInstitution(principal, institutionId),
    };
  }

  private teacherCards(principal: Principal, institutionId: string, today: string): Cards {
    const week = once(
      async () =>
        (await this.timetable.list(principal, { staffMemberId: 'me', institutionId })).data,
    );
    return {
      [CardName.todayTimetable]: async () => todaysLessons(await week(), today),
      [CardName.diaryDue]: async () =>
        this.diary.dueOf(principal, institutionId, today, diaryLessons(await week(), today)),
      [CardName.attendanceCard]: () => this.attendance.ofClassTeacher(principal, institutionId),
      [CardName.recentDiaryEntries]: async () =>
        (await this.diary.recentOf(principal, institutionId)).map(diaryCard),
      [CardName.recentResults]: () => this.recentResults.forTeacher(principal, institutionId),
    };
  }

  private parentCards(principal: Principal, studentId: string, today: string): Cards {
    return {
      [CardName.todayTimetable]: async () =>
        todaysLessons((await this.timetable.list(principal, { studentId })).data, today),
      [CardName.attendanceCard]: () => this.attendance.ofStudent(principal, studentId),
      [CardName.recentMarks]: async () =>
        (await this.results.read(principal, studentId, {})).results
          .slice(-RECENT_MARKS)
          .toReversed()
          .map(({ subjects: _subjects, ...card }) => card),
      [CardName.diaryNotes]: async () =>
        (await this.diary.list(principal, { studentId, date: today })).data
          .slice(0, DIARY_NOTES)
          .map(diaryCard),
    };
  }
}
