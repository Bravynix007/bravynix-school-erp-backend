import { Injectable } from '@nestjs/common';
import type { Tx } from '../../platform/database/index.js';
import { Notifications } from '../../platform/notifications/index.js';
import { ExamPeople } from './exam-people.js';
import type { ExamRow } from './exam.repository.js';
import { resultPublishedNotice } from './result-publication.notice.js';
import type { ResultPublicationRow } from './result-publication.repository.js';

/**
 * Tells the guardians of a section's published result (PRD 10: "Result published", students and parents of that
 * section, push). The notice is a job saved in the caller's transaction, so it exists only if the publication does. A
 * section is a few hundred children at most, far below what one notice may name.
 */
@Injectable()
export class ResultPublicationNotifier {
  constructor(
    private readonly notifications: Notifications,
    private readonly examPeople: ExamPeople,
  ) {}

  /**
   * The guardians, with the child, of the students whose result was published and who sat in the section on `day`
   * (the last day a paper was sat), each person once per child.
   */
  async published(
    tx: Tx,
    exam: ExamRow,
    publication: ResultPublicationRow,
    studentIds: ReadonlySet<string>,
    day: string,
    by: string,
  ): Promise<void> {
    const guardians = await this.examPeople.guardianReceivers(tx, publication.section_id, day);
    const receivers = guardians.filter((guardian) => studentIds.has(guardian.studentId));
    if (receivers.length === 0) return;
    await this.notifications.notify(tx, resultPublishedNotice(exam, publication, receivers), by);
  }
}
