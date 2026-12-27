import { noticeText, type Notice, type Receiver } from '../../platform/notifications/index.js';
import type { ExamPaperRow } from './exam-paper.repository.js';
import type { ExamRow } from './exam.repository.js';

/** The screen a notice about an exam opens (DDD 9.8). */
const EXAM_TARGET = 4;
/** The category of the notices about datesheets and results (DDD 9.8). */
const EXAM_CATEGORY = 4;
/** The inbox tab of a notice for one person: "Only for you". */
const ONLY_FOR_YOU = 1;

/** What happened to a paper of a published datesheet. */
export type PaperChange = 'added' | 'changed' | 'removed';

/**
 * The notice that a datesheet is out (PRD 7.11, API design 10.7): the exam and the days it runs, which are what the
 * datesheet screen shows and never more (SDD 18). Its key is the exam, so the job that writes it can run twice
 * without telling anyone twice.
 */
export function publishedNotice(exam: ExamRow, receivers: readonly Receiver[]): Notice {
  return {
    societyId: exam.society_id,
    institutionId: exam.institution_id,
    sourceKey: `datesheet:${exam.id}`,
    occurredAt: exam.updated_at,
    category: EXAM_CATEGORY,
    tab: ONLY_FOR_YOU,
    ...noticeText('exams.datesheet_published', {
      examName: exam.name,
      startDate: exam.start_date,
      endDate: exam.end_date,
    }),
    target: { type: EXAM_TARGET, id: exam.id },
    receivers: [...receivers],
  };
}

/**
 * The notice that a paper of a published datesheet was added, changed or removed. Its key is the paper and its
 * version, so each change is a new notice and a job that runs twice tells no one twice.
 */
export function paperNotice(
  exam: ExamRow,
  paper: ExamPaperRow,
  subjectName: string,
  change: PaperChange,
  receivers: readonly Receiver[],
): Notice {
  return {
    societyId: exam.society_id,
    institutionId: exam.institution_id,
    sourceKey: `datesheet-paper:${paper.id}:v${paper.version.toString()}`,
    occurredAt: change === 'added' ? paper.created_at : paper.updated_at,
    category: EXAM_CATEGORY,
    tab: ONLY_FOR_YOU,
    ...noticeText('exams.datesheet_paper', { examName: exam.name, subjectName, change }),
    target: { type: EXAM_TARGET, id: exam.id },
    receivers: [...receivers],
  };
}
