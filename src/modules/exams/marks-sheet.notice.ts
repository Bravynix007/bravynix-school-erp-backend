import type { Notice, Receiver } from '../../platform/notifications/index.js';
import type { MarksSheetRow } from './marks-sheet.repository.js';

/** The screen a notice about a marks sheet opens (DDD 9.8). */
const MARKS_SHEET_TARGET = 9;
/** The category 7, Marks sheets (DDD 9.8): the one an Owner or an Admin can switch off for these notices. */
const MARKS_SHEET_CATEGORY = 7;
/** The inbox tab of a notice for people one by one: "Only for you". */
const ONLY_FOR_YOU = 1;

/** What the admins are told about a sheet: it went in for checking, or a Submitted one was corrected. */
export type SheetEvent = 'submitted' | 'changed';

/** What a notice says of the sheet it is about, and never a mark or a student (SDD 18). */
export interface SheetSubject {
  examName: string;
  subjectName: string;
  /** The class and the section, such as `10th A`. */
  sectionLabel: string;
}

/**
 * The notice to the admins that a paper's marks were submitted (PRD 10, API design 10.15) or, a Submitted sheet being
 * corrected (D4), changed, both at the moment the row last changed, as the database stamped it. The key of the first is the sheet, which is submitted once; that of the second is the sheet
 * and its version, so each correction is a new notice and a job that runs twice tells no one twice.
 */
export function marksSheetNotice(
  event: SheetEvent,
  sheet: MarksSheetRow,
  about: SheetSubject,
  receivers: readonly Receiver[],
): Notice {
  const submitted = event === 'submitted';
  return {
    societyId: sheet.society_id,
    institutionId: sheet.institution_id,
    sourceKey: submitted
      ? `marks-submitted:${sheet.id}`
      : `marks-changed:${sheet.id}:v${sheet.version.toString()}`,
    occurredAt: sheet.updated_at,
    category: MARKS_SHEET_CATEGORY,
    tab: ONLY_FOR_YOU,
    title: submitted ? 'Marks submitted' : 'Marks changed',
    body: `${about.examName}: the ${about.subjectName} marks of ${about.sectionLabel} were ${
      submitted ? 'submitted for checking' : 'changed after they were submitted'
    }.`,
    target: { type: MARKS_SHEET_TARGET, id: sheet.id },
    receivers: [...receivers],
  };
}
