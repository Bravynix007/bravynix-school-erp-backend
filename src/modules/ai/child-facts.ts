/**
 * What the assistant may know about one child (PRD 7.15, decision 28): their class and seven sources, and nothing
 * else: no section, no remarks, no goals, no contact detail. Each source is `null` when it could not be read just now, which is not the same as empty:
 * the assistant says it is not available instead of saying there is none. No field names a person: the child is "the
 * student" and teachers are never named (SDD 13.6).
 */
export interface ChildFacts {
  /** `YYYY-MM-DD`, India time. */
  today: string;
  /** The class the child is in now, such as `7th`; `null` while they have none. */
  className: string | null;
  attendance: AttendanceFacts | null;
  results: ResultFacts[] | null;
  upcomingExams: ExamFacts[] | null;
  homework: HomeworkFacts[] | null;
  fees: FeeFacts | null;
  timetable: TimetableDayFacts[] | null;
  events: EventFacts[] | null;
  stars: StarFacts | null;
}

export interface AttendanceFacts {
  /** `present`, `absent`, `late`, `half_day`, `leave`, `holiday`, `not_marked` or `not_enrolled`. */
  todayStatus: string;
  /** `YYYY-MM`. */
  month: string;
  /** Present and Late count, Half day as half, over the days marked this month; null when none was. */
  monthPercentage: number | null;
  /** The same from the year's start to today. */
  yearPercentage: number | null;
  absentDaysThisMonth: number;
}

export interface ResultFacts {
  exam: string;
  obtained: number;
  max: number;
  percentage: number;
  grade: string | null;
  passed: boolean;
  subjects: { subject: string; obtained: number | null; max: number; absent: boolean }[];
}

export interface ExamFacts {
  name: string;
  startDate: string;
  endDate: string;
}

export interface HomeworkFacts {
  date: string;
  subject: string;
  description: string;
}

export interface FeeFacts {
  /** False when no fee structure bills the student this year. */
  billed: boolean;
  totalPayable: string;
  paid: string;
  balance: string;
  instalments: { no: number; dueDate: string; amountDue: string; status: string }[];
}

export interface TimetableDayFacts {
  /** 1 Monday to 6 Saturday. */
  dayOfWeek: number;
  periods: { start: string; end: string; subject: string }[];
}

export interface EventFacts {
  title: string;
  startDate: string;
  endDate: string;
  holiday: boolean;
}

export interface StarFacts {
  total: number;
  silver: number;
  gold: number;
  platinum: number;
  /** The tier and the day only: the words of a star nearly always name the child. */
  recent: { tier: number; date: string }[];
}
