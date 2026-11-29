import { Injectable } from '@nestjs/common';
import type { Tx } from '../../platform/database/index.js';
import { GrantDirectory } from '../../platform/identity/index.js';
import { Notifications } from '../../platform/notifications/index.js';
import { SectionDirectory, SubjectDirectory } from '../academic-setup/index.js';
import type { ExamPaperRow } from './exam-paper.repository.js';
import type { ExamRow } from './exam.repository.js';
import { marksSheetNotice, type SheetEvent } from './marks-sheet.notice.js';
import type { MarksSheetRow } from './marks-sheet.repository.js';

/**
 * Tells the admins of an Institution that its marks are in for checking, or were changed after that (PRD 10, API
 * design 10.14 and 10.15): the Society's Owners and the Institution's Admins, except the person who did it. The notice
 * is a job saved in the caller's transaction, so it exists only if the change does.
 */
@Injectable()
export class MarksSheetNotifier {
  constructor(
    private readonly notifications: Notifications,
    private readonly grants: GrantDirectory,
    private readonly subjects: SubjectDirectory,
    private readonly sections: SectionDirectory,
  ) {}

  async tell(
    tx: Tx,
    event: SheetEvent,
    sheet: MarksSheetRow,
    paper: ExamPaperRow,
    exam: ExamRow,
    by: string,
  ): Promise<void> {
    const [owners, admins] = await Promise.all([
      this.grants.societyOwners(sheet.society_id),
      this.grants.adminUserIds(sheet.society_id, sheet.institution_id),
    ]);
    const receivers = [...new Set([...owners.map((owner) => owner.id), ...admins])]
      .filter((id) => id !== by)
      .map((userId) => ({ userId }));
    if (receivers.length === 0) return;
    const [subjects, sections] = await Promise.all([
      this.subjects.names(tx, [paper.subject_id]),
      this.sections.names(tx, [paper.section_id]),
    ]);
    const section = sections.get(paper.section_id);
    await this.notifications.notify(
      tx,
      marksSheetNotice(
        event,
        sheet,
        {
          examName: exam.name,
          subjectName: subjects.get(paper.subject_id) ?? 'exam',
          sectionLabel: section ? `${section.className} ${section.displayName}` : 'the section',
        },
        receivers,
      ),
      by,
    );
  }
}
