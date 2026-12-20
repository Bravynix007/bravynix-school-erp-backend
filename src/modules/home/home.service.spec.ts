import { Logger } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { FixedClock } from '../../common/time/clock.js';
import type { PersonDirectory } from '../../platform/identity/index.js';
import type { NotificationsService } from '../../platform/notifications/index.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type {
  ChildContexts,
  InstitutionContext,
  LogoFiles,
  ScopeService,
} from '../../platform/tenancy/index.js';
import type { EnquiryService } from '../admissions/index.js';
import type { AdBannerService } from '../ads/index.js';
import type { AttendanceCards } from '../attendance/index.js';
import type { DiaryService } from '../diary/index.js';
import type { EventService } from '../events/index.js';
import type { FeeSnapshot } from '../fees/index.js';
import type { RecentResultsService, StudentResultService } from '../exams/index.js';
import type { HomeCounts } from '../people/index.js';
import type { TimetableEntryService } from '../timetable/index.js';
import { HomeService } from './home.service.js';

const INSTITUTION = '0195f0c2-7a1b-7c3d-8e4f-0123456789ab';
const STUDENT = '0195f0c2-7a1b-7c3d-8e4f-0123456789ac';
const TODAY = '2026-11-17';
const context = { institutionId: INSTITUTION, societyId: 's', tenant: {} } as InstitutionContext;
const principal = (roleCode: Principal['roleCode']): Principal => ({
  personId: 'p',
  sessionId: 'x',
  roleCode,
  societyId: 's',
  clientType: 'mobile',
  viaSupportAccess: false,
  displayName: null,
});
const event = (id: string, isHoliday = false) => ({ id, isHoliday });

function build(logos: ReadonlyMap<string, string> = new Map()) {
  const tx = {} as Tx;
  const database = {
    transaction: vi.fn<DatabaseService['transaction']>((_tenant, work) => work(tx)),
  };
  const logoFiles = { logoUrls: vi.fn<LogoFiles['logoUrls']>().mockResolvedValue(logos) };
  const scope = {
    requireInstitution: vi.fn<ScopeService['requireInstitution']>().mockResolvedValue(context),
  };
  const children = { of: vi.fn<ChildContexts['of']>().mockResolvedValue(context) };
  const people = {
    firstNameOf: vi.fn<PersonDirectory['firstNameOf']>().mockResolvedValue('Anna'),
  };
  const notifications = {
    unreadCount: vi.fn<NotificationsService['unreadCount']>().mockResolvedValue({ count: 3 }),
  };
  const banners = { carousel: vi.fn<AdBannerService['carousel']>().mockResolvedValue([]) };
  const events = {
    list: vi
      .fn<EventService['list']>()
      .mockResolvedValue(
        ApiResult.list(
          [
            event('1'),
            event('h', true),
            event('2'),
            event('3'),
            event('4'),
            event('5'),
            event('6'),
          ] as never,
          null,
        ),
      ),
  };
  const counts = {
    of: vi.fn<HomeCounts['of']>().mockResolvedValue({ totalStudents: 30, teachersAndStaff: 4 }),
    studentTrend: vi
      .fn<HomeCounts['studentTrend']>()
      .mockResolvedValue([{ date: TODAY, students: 30 }]),
  };
  const fees = {
    ofInstitution: vi.fn<FeeSnapshot['ofInstitution']>().mockResolvedValue({
      total: '100.00',
      collected: '25.00',
      pending: '75.00',
      collectedPercent: 25,
    }),
  };
  const enquiries = {
    overview: vi.fn<EnquiryService['overview']>().mockResolvedValue({
      pendingCount: 2,
      actionRequired: [{ id: 'e1' }] as never,
      recent: [{ id: 'e2' }] as never,
    }),
    split: vi
      .fn<EnquiryService['split']>()
      .mockResolvedValue({ newEnquiries: 4, visited: 2, followUpsDue: 3 }),
  };
  const timetable = {
    list: vi.fn<TimetableEntryService['list']>().mockResolvedValue(
      ApiResult.list(
        [
          {
            dayOfWeek: 2,
            timeSlot: { periodNo: 1, label: null, startTime: '08:30', endTime: '09:10' },
            isBreak: false,
            subject: null,
            teacher: null,
            sectionName: 'A',
            className: '10th',
          },
          { dayOfWeek: 3, timeSlot: { periodNo: 1 } },
        ] as never,
        null,
      ),
    ),
  };
  const attendance = {
    ofClassTeacher: vi.fn<AttendanceCards['ofClassTeacher']>().mockResolvedValue(null),
    ofStudent: vi.fn<AttendanceCards['ofStudent']>().mockResolvedValue(null),
    ofInstitutionWeek: vi.fn<AttendanceCards['ofInstitutionWeek']>().mockResolvedValue({
      days: [{ date: TODAY, percentage: 94 }],
      weekPercentage: 94,
      previousWeekPercentage: 92,
    }),
  };
  const entry = {
    id: 'd1',
    diaryDate: TODAY,
    subject: { id: 's', name: 'Maths' },
    description: 'Do it',
    teacher: null,
    sectionName: 'A',
    className: '10th',
  };
  const diary = {
    recentOf: vi.fn<DiaryService['recentOf']>().mockResolvedValue([entry] as never),
    dueOf: vi.fn<DiaryService['dueOf']>().mockResolvedValue(2),
    list: vi.fn<DiaryService['list']>().mockResolvedValue(ApiResult.list([entry] as never, null)),
  };
  const results = {
    read: vi.fn<StudentResultService['read']>().mockResolvedValue({
      results: ['one', 'two', 'three', 'four'].map((name) => ({
        exam: { id: name, name, examType: 1 },
        subjects: [{}],
        percentage: 50,
      })),
    } as never),
  };
  const recent = { forTeacher: vi.fn<RecentResultsService['forTeacher']>().mockResolvedValue([]) };
  const service = new HomeService(
    database as unknown as DatabaseService,
    scope as unknown as ScopeService,
    children as unknown as ChildContexts,
    logoFiles as unknown as LogoFiles,
    people as unknown as PersonDirectory,
    notifications as unknown as NotificationsService,
    banners as unknown as AdBannerService,
    events as unknown as EventService,
    counts as unknown as HomeCounts,
    enquiries as unknown as EnquiryService,
    fees as unknown as FeeSnapshot,
    timetable as unknown as TimetableEntryService,
    attendance as unknown as AttendanceCards,
    diary as unknown as DiaryService,
    results as unknown as StudentResultService,
    recent as unknown as RecentResultsService,
    new FixedClock(new Date(`${TODAY}T05:00:00.000Z`)),
  );
  return {
    service,
    scope,
    children,
    events,
    enquiries,
    fees,
    attendance,
    results,
    timetable,
    diary,
    counts,
    database,
    logoFiles,
    tx,
  };
}

const dataOf = (result: ApiResult<unknown>) => result.data as Record<string, unknown>;

describe('HomeService', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  it('gives an Owner the shared cards and the tiles, and the next 5 events without holidays', async () => {
    const { service, scope, events } = build();
    const result = await service.read(principal(RoleCode.SocietyOwner), {
      institutionId: INSTITUTION,
    });
    expect(scope.requireInstitution).toHaveBeenCalledWith(expect.anything(), INSTITUTION);
    expect(result.options.meta).toEqual({ failedCards: [] });
    const data = dataOf(result);
    expect(data.greeting).toEqual({
      firstName: 'Anna',
      roleName: 'Society Owner',
      date: TODAY,
      logoUrl: null,
    });
    expect(data.unreadCount).toBe(3);
    expect((data.upcomingEvents as { id: string }[]).map((e) => e.id)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
    ]);
    expect(data.tiles).toEqual({
      totalStudents: 30,
      teachersAndStaff: 4,
      pendingAdmissions: 2,
      upcomingEvents: 6,
    });
    expect(data.actionRequired).toEqual([{ id: 'e1' }]);
    expect(data.recentAdmissions).toEqual([{ id: 'e2' }]);
    expect(data.studentTrend).toEqual([{ date: TODAY, students: 30 }]);
    expect(data.weekAttendance).toEqual({
      days: [{ date: TODAY, percentage: 94 }],
      weekPercentage: 94,
      previousWeekPercentage: 92,
    });
    expect(data.admissionsSplit).toEqual({ newEnquiries: 4, visited: 2, followUpsDue: 3 });
    expect(data.feesSnapshot).toEqual(expect.objectContaining({ collectedPercent: 25 }));
    expect(data).not.toHaveProperty('todayTimetable');
    expect(events.list).toHaveBeenCalledWith(expect.anything(), {
      from: TODAY,
      to: '2027-11-17',
      institutionId: INSTITUTION,
    });
  });

  it('gives a teacher today’s lessons, the diary and the results, and a parent the child’s own cards', async () => {
    const { service, children, results, timetable, events } = build();
    const teacher = dataOf(
      await service.read(principal(RoleCode.TeacherStaff), { institutionId: INSTITUTION }),
    );
    expect(timetable.list).toHaveBeenCalledWith(expect.anything(), {
      staffMemberId: 'me',
      institutionId: INSTITUTION,
    });
    expect(teacher.todayTimetable).toEqual([expect.objectContaining({ periodNo: 1 })]);
    expect(teacher.attendanceCard).toBeNull();
    expect(teacher.recentDiaryEntries).toEqual([expect.objectContaining({ id: 'd1' })]);
    expect(teacher.recentResults).toEqual([]);
    expect(teacher.diaryDue).toBe(2);
    const parent = dataOf(
      await service.read(principal(RoleCode.StudentParent), { studentId: STUDENT }),
    );
    expect(children.of).toHaveBeenCalledWith(expect.anything(), STUDENT);
    expect(timetable.list).toHaveBeenCalledWith(expect.anything(), { studentId: STUDENT });
    expect(events.list).toHaveBeenLastCalledWith(expect.anything(), {
      from: TODAY,
      to: '2027-11-17',
      studentId: STUDENT,
    });
    expect(results.read).toHaveBeenCalledWith(expect.anything(), STUDENT, {});
    expect((parent.recentMarks as { exam: { name: string } }[]).map((m) => m.exam.name)).toEqual([
      'four',
      'three',
      'two',
    ]);
    expect(parent.recentMarks).toEqual(
      expect.not.arrayContaining([
        expect.objectContaining({ subjects: expect.anything() as unknown }),
      ]),
    );
    expect(parent.diaryNotes).toEqual([expect.objectContaining({ description: 'Do it' })]);
  });

  it('asks the diary how many of a teacher’s lessons of today have no entry, from the same week it read once', async () => {
    const { service, timetable, diary } = build();
    timetable.list.mockResolvedValue(
      ApiResult.list(
        [
          { dayOfWeek: 2, sectionId: 'sec-a', isBreak: false, subject: { id: 'maths', name: 'M' } },
          { dayOfWeek: 2, sectionId: 'sec-a', isBreak: true, subject: null },
          { dayOfWeek: 3, sectionId: 'sec-b', isBreak: false, subject: { id: 'art', name: 'A' } },
        ] as never,
        null,
      ),
    );
    await service.read(principal(RoleCode.TeacherStaff), { institutionId: INSTITUTION });
    expect(timetable.list).toHaveBeenCalledTimes(1);
    expect(diary.dueOf).toHaveBeenCalledWith(expect.anything(), INSTITUTION, TODAY, [
      { sectionId: 'sec-a', subjectId: 'maths' },
    ]);
  });

  it('names the diary card when it cannot be counted, and keeps the other cards', async () => {
    const { service, diary } = build();
    diary.dueOf.mockRejectedValue(new Error('down'));
    const result = await service.read(principal(RoleCode.TeacherStaff), {
      institutionId: INSTITUTION,
    });
    expect(result.options.meta).toEqual({ failedCards: ['diaryDue'] });
    expect(dataOf(result).diaryDue).toBeNull();
    expect(dataOf(result).todayTimetable).not.toBeNull();
  });

  it('leaves the diary count out of an Owner’s and a parent’s home', async () => {
    const { service, diary } = build();
    for (const read of [
      service.read(principal(RoleCode.InstitutionAdmin), { institutionId: INSTITUTION }),
      service.read(principal(RoleCode.StudentParent), { studentId: STUDENT }),
    ]) {
      expect(dataOf(await read)).not.toHaveProperty('diaryDue');
    }
    expect(diary.dueOf).not.toHaveBeenCalled();
  });

  it('leaves the charts of an Owner out of a teacher’s and a parent’s home, and reads them for the Institution asked', async () => {
    const { service, counts, enquiries, fees, attendance } = build();
    const teacher = dataOf(
      await service.read(principal(RoleCode.TeacherStaff), { institutionId: INSTITUTION }),
    );
    const parent = dataOf(
      await service.read(principal(RoleCode.StudentParent), { studentId: STUDENT }),
    );
    for (const data of [teacher, parent]) {
      for (const card of ['studentTrend', 'weekAttendance', 'admissionsSplit', 'feesSnapshot']) {
        expect(data).not.toHaveProperty(card);
      }
    }
    expect(counts.studentTrend).not.toHaveBeenCalled();
    expect(enquiries.split).not.toHaveBeenCalled();
    expect(fees.ofInstitution).not.toHaveBeenCalled();
    expect(attendance.ofInstitutionWeek).not.toHaveBeenCalled();
    await service.read(principal(RoleCode.InstitutionAdmin), { institutionId: INSTITUTION });
    expect(counts.studentTrend).toHaveBeenCalledWith(expect.anything(), INSTITUTION);
    expect(enquiries.split).toHaveBeenCalledWith(expect.anything(), INSTITUTION);
    expect(fees.ofInstitution).toHaveBeenCalledWith(expect.anything(), INSTITUTION);
    expect(attendance.ofInstitutionWeek).toHaveBeenCalledWith(expect.anything(), INSTITUTION);
  });

  it('names a chart that fails and still answers with the others', async () => {
    const { service, fees, counts } = build();
    fees.ofInstitution.mockRejectedValue(new Error('down'));
    counts.studentTrend.mockRejectedValue(new Error('down'));
    const result = await service.read(principal(RoleCode.SocietyOwner), {
      institutionId: INSTITUTION,
    });
    expect((result.options.meta as { failedCards: string[] }).failedCards.toSorted()).toEqual([
      'feesSnapshot',
      'studentTrend',
    ]);
    expect(dataOf(result).feesSnapshot).toBeNull();
    expect(dataOf(result).admissionsSplit).not.toBeNull();
  });

  it('names the cards that fail and still answers with the rest', async () => {
    const { service, enquiries, counts } = build();
    enquiries.overview.mockRejectedValue(new Error('down'));
    counts.of.mockResolvedValue({ totalStudents: 1, teachersAndStaff: 1 });
    const result = await service.read(principal(RoleCode.InstitutionAdmin), {
      institutionId: INSTITUTION,
    });
    expect((result.options.meta as { failedCards: string[] }).failedCards.toSorted()).toEqual([
      'actionRequired',
      'recentAdmissions',
      'tiles',
    ]);
    expect(dataOf(result).tiles).toBeNull();
    expect(dataOf(result).unreadCount).toBe(3);
  });

  it('refuses a request that names the wrong thing before it reads anything', async () => {
    const { service, scope } = build();
    await expect(service.read(principal(RoleCode.SocietyOwner), {})).rejects.toBeInstanceOf(
      AppException,
    );
    await expect(
      service.read(principal(RoleCode.StudentParent), { institutionId: INSTITUTION }),
    ).rejects.toBeInstanceOf(AppException);
    expect(scope.requireInstitution).not.toHaveBeenCalled();
  });

  describe('the school logo in the greeting', () => {
    const own = 'https://cdn.test/institution.png';
    const society = 'https://cdn.test/society.png';

    it('is the Institution’s, read in the context of the screen', async () => {
      const t = build(
        new Map([
          [INSTITUTION, own],
          ['s', society],
        ]),
      );
      const data = dataOf(
        await t.service.read(principal(RoleCode.InstitutionAdmin), { institutionId: INSTITUTION }),
      );
      expect(t.database.transaction).toHaveBeenCalledWith(context.tenant, expect.any(Function));
      expect(t.logoFiles.logoUrls).toHaveBeenCalledWith(t.tx, [INSTITUTION, 's']);
      expect(data.greeting).toMatchObject({ logoUrl: own });
    });

    it('is the Society’s while the Institution has none, for a parent too', async () => {
      const t = build(new Map([['s', society]]));
      const data = dataOf(
        await t.service.read(principal(RoleCode.StudentParent), { studentId: STUDENT }),
      );
      expect(t.children.of).toHaveBeenCalledWith(expect.anything(), STUDENT);
      expect(data.greeting).toMatchObject({ logoUrl: society });
    });

    it('fails the greeting alone when the logo cannot be read, as any card does', async () => {
      const t = build();
      t.logoFiles.logoUrls.mockRejectedValueOnce(new Error('down'));
      const result = await t.service.read(principal(RoleCode.SocietyOwner), {
        institutionId: INSTITUTION,
      });
      expect(dataOf(result).greeting).toBeNull();
      expect(result.options.meta).toEqual({ failedCards: ['greeting'] });
    });
  });
});
