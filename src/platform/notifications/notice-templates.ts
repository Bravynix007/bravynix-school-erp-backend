/**
 * What each automatic alert says, without its words: a key and the facts it names. A language writes one text for
 * every key (`notice-texts.en.ts`), so an alert can be written in the language of the person who gets it (PRD 11.3).
 * Dates are `YYYY-MM-DD` and numbers are numbers: each language writes them its own way. Words a person typed (a
 * title, a name, a venue) are kept as typed.
 *
 * A job queued by the version before is written by this one, so a fact added to a key that exists is optional and
 * every language writes the alert without it.
 */
export interface NoticeParams {
  'attendance.absent': { firstName: string; date: string };
  'diary.entry': { subjectName: string; date: string };
  'fees.due_soon': { studentName: string; dueDate: string };
  'fees.due_today': { studentName: string };
  'fees.overdue': { studentName: string; dueDate: string };
  'fees.payment_recorded': { studentName: string };
  'fees.overdue_list': { students: number };
  'events.notice': {
    change: 'created' | 'updated' | 'cancelled';
    isHoliday: boolean;
    title: string;
    startDate: string;
    endDate: string;
    venue: string | null;
  };
  'exams.datesheet_published': { examName: string; startDate: string; endDate: string };
  'exams.datesheet_paper': {
    examName: string;
    subjectName: string;
    change: 'added' | 'changed' | 'removed';
  };
  'exams.result_published': { examName: string };
  'exams.marks_sheet': {
    event: 'submitted' | 'changed';
    examName: string;
    subjectName: string;
    sectionLabel: string;
  };
  'billing.due_raised': { institutionName: string };
  'ai.cap': { institutionName: string; reached: boolean };
  'ai.report': { institutionName: string; reason: number };
  'admissions.follow_up': { studentName: string };
  /** `institutionName` is empty when it could not be read. */
  'people.admin_access': { granted: boolean; institutionName: string };
}

export type NoticeKey = keyof NoticeParams;

/** One alert: its key and the facts that key names. It is kept with the job, so it must stay plain data. */
export type NoticeTemplate<K extends NoticeKey = NoticeKey> = {
  [P in K]: { key: P; params: NoticeParams[P] };
}[K];

export interface NoticeText {
  title: string;
  body: string;
}

/** Every alert in one language: a language that misses one does not compile. */
export type NoticeCatalogue = {
  [K in NoticeKey]: (params: NoticeParams[K]) => NoticeText;
};
