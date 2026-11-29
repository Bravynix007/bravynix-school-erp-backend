import { Injectable } from '@nestjs/common';
import type { Tx } from '../../platform/database/index.js';
import { Notifications, type Receiver } from '../../platform/notifications/index.js';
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
   * The guardians, with the child, of the students whose result was published, each person once per child. A student
   * is on the result for the days they sat in the section, so the guardians are looked up on every paper's day: a
   * student who moved out of the section before its last paper is still told of the result they are on.
   */
  async published(
    tx: Tx,
    exam: ExamRow,
    publication: ResultPublicationRow,
    studentIds: ReadonlySet<string>,
    days: readonly string[],
    by: string,
  ): Promise<void> {
    const receivers = new Map<string, Receiver>();
    for (const day of new Set(days)) {
      for (const guardian of await this.examPeople.guardianReceivers(
        tx,
        publication.section_id,
        day,
      )) {
        if (studentIds.has(guardian.studentId)) {
          receivers.set(`${guardian.userId}:${guardian.studentId}`, guardian);
        }
      }
    }
    if (receivers.size === 0) return;
    await this.notifications.notify(
      tx,
      resultPublishedNotice(exam, publication, [...receivers.values()]),
      by,
    );
  }
}
