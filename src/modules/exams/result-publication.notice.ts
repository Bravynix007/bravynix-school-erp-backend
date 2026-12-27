import { noticeText, type Notice, type Receiver } from '../../platform/notifications/index.js';
import type { ExamRow } from './exam.repository.js';
import type { ResultPublicationRow } from './result-publication.repository.js';

/** The screen a notice about a result opens (DDD 9.8). */
const RESULT_TARGET = 5;
/** The category of the notices about datesheets and results (DDD 9.8). */
const EXAM_CATEGORY = 4;
/** The inbox tab of a notice for one person: "Only for you". */
const ONLY_FOR_YOU = 1;

/**
 * The notice that a section's result is out (PRD 10): the exam and nothing of the marks, which are what the result
 * screen shows and never more (SDD 18). Its key is the publication, so the job that writes it can run twice without
 * telling anyone twice, and a re-publication after a withdrawal is a new notice. It is stamped with the time the
 * database gave the publication.
 */
export function resultPublishedNotice(
  exam: ExamRow,
  publication: ResultPublicationRow,
  receivers: readonly Receiver[],
): Notice {
  return {
    societyId: publication.society_id,
    institutionId: publication.institution_id,
    sourceKey: `result:${publication.id}`,
    occurredAt: publication.published_at,
    category: EXAM_CATEGORY,
    tab: ONLY_FOR_YOU,
    ...noticeText('exams.result_published', { examName: exam.name }),
    target: { type: RESULT_TARGET, id: publication.id },
    receivers: [...receivers],
  };
}
