import type { CarouselBanner } from '../ads/index.js';
import type { AdmissionsSplit, EnquiryCard } from '../admissions/index.js';
import type {
  ClassAttendanceCard,
  StudentAttendanceCard,
  WeekAttendanceCard,
} from '../attendance/index.js';
import type { RecentResultCard } from '../exams/index.js';
import type { EventResource } from '../events/index.js';
import type { FeesSnapshot } from '../fees/index.js';
import type { TrendPoint } from '../people/index.js';
import type { DiaryCard, LessonCard } from './home.rules.js';

/** The greeting header: the app adds "Good morning" and the like from the hour. */
export interface GreetingCard {
  /** `null` for a person who gave no first name. */
  firstName: string | null;
  roleName: string;
  /** Today in IST, `YYYY-MM-DD`. */
  date: string;
  /** The public address of the school's logo: the Institution's, else its Society's; `null` when neither has one. */
  logoUrl: string | null;
}

/** The four tiles of an Owner or an Admin. */
export interface TilesCard {
  totalStudents: number;
  teachersAndStaff: number;
  pendingAdmissions: number;
  upcomingEvents: number;
}

/** One result of the child as the parent's card shows it: the exam and how the child did, without the subjects. */
export interface MarksCard {
  exam: { id: string; name: string; examType: number };
  publishedAt: string | null;
  totalObtained: number;
  totalMax: number;
  percentage: number;
  gradeName: string | null;
  isPassed: boolean;
}

/**
 * HOME-01 `data` (API design 10.27): the cards every role has, and those of the active role. A card that could not
 * be computed is `null` and named in `meta.failedCards`; a card with nothing to say for this person (a teacher who
 * leads no section) is `null` too, and not named there.
 */
export interface HomeResource {
  greeting: GreetingCard | null;
  /** 0 to 10; the app shows 9+ above nine. */
  unreadCount: number | null;
  banners: CarouselBanner[] | null;
  upcomingEvents: EventResource[] | null;
  /** Owner and Admin. */
  tiles?: TilesCard | null;
  actionRequired?: EnquiryCard[] | null;
  recentAdmissions?: EnquiryCard[] | null;
  /** The students the Institution had at the end of each of the last eight weeks, the earliest first. */
  studentTrend?: TrendPoint[] | null;
  /** The last seven days of attendance, and the week before. */
  weekAttendance?: WeekAttendanceCard | null;
  admissionsSplit?: AdmissionsSplit | null;
  /** The current year's fees; `null` while the Institution has no current year. */
  feesSnapshot?: FeesSnapshot | null;
  /** Teacher and parent. */
  todayTimetable?: LessonCard[] | null;
  /** Teacher: the section they lead; parent: the child. */
  attendanceCard?: ClassAttendanceCard | StudentAttendanceCard | null;
  /** Teacher: the lessons of today with no diary entry yet. */
  diaryDue?: number | null;
  /** Teacher. */
  recentDiaryEntries?: DiaryCard[] | null;
  recentResults?: RecentResultCard[] | null;
  /** Parent. */
  recentMarks?: MarksCard[] | null;
  diaryNotes?: DiaryCard[] | null;
}
