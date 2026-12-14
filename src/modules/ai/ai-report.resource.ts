import type { PersonRef } from '../../platform/identity/index.js';
import type { InstitutionName } from '../../platform/tenancy/index.js';
import type { AiReportPlatformRow, AiReportScopeRow } from './ai-report.repository.js';
import type { ChatCopyMessage } from './ai-report.rules.js';

/** AI-05 and AI-06 (API design 10.25): a report as an Owner or Admin reads it, never with the chat copy (D7). */
export interface AiReportResource {
  id: string;
  createdAt: string;
  version: number;
  institution: { id: string; name: string };
  /** 1 Wrong answer, 2 Suspicious or unsafe, 3 Other. */
  reason: number;
  comment: string | null;
  /** The answer that was reported; `null` once the report is resolved. */
  reportedAnswer: string | null;
  /** 1 New, 2 In review, 3 Resolved. */
  reportStatus: number;
  resolutionNote: string | null;
  statusChangedAt: string | null;
  chatPurgedAt: string | null;
}

/** PLT-34 (API design 10.28): the same, with the Society, the child and who reported; PLT-35 adds the chat copy. */
export interface PlatformAiReportResource extends AiReportResource {
  society: { id: string; name: string };
  studentId: string;
  reporter: { id: string; displayName: string } | null;
  statusChangedBy: { id: string; displayName: string } | null;
}

export interface PlatformAiReportDetail extends PlatformAiReportResource {
  /** The day's chat up to the answer; `null` once the report is resolved. */
  chatCopy: ChatCopyMessage[] | null;
}

export function aiReportResource(
  row: AiReportScopeRow,
  names: ReadonlyMap<string, InstitutionName>,
): AiReportResource {
  return {
    id: row.id,
    createdAt: row.created_at.toISOString(),
    version: row.version,
    institution: { id: row.institution_id, name: names.get(row.institution_id)?.name ?? '' },
    reason: row.reason,
    comment: row.comment,
    reportedAnswer: row.reported_answer,
    reportStatus: row.report_status,
    resolutionNote: row.resolution_note,
    statusChangedAt: row.status_changed_at?.toISOString() ?? null,
    chatPurgedAt: row.chat_purged_at?.toISOString() ?? null,
  };
}

const person = (id: string | null, people: ReadonlyMap<string, PersonRef>) =>
  id === null ? null : { id, displayName: people.get(id)?.displayName ?? '' };

export function platformAiReportResource(
  row: AiReportPlatformRow,
  names: ReadonlyMap<string, InstitutionName>,
  people: ReadonlyMap<string, PersonRef>,
): PlatformAiReportResource {
  return {
    ...aiReportResource(row, names),
    society: {
      id: row.society_id,
      name: names.get(row.institution_id)?.societyName ?? '',
    },
    studentId: row.student_id,
    reporter: person(row.reporter_user_id, people),
    statusChangedBy: person(row.status_changed_by, people),
  };
}

/** The people a page of reports names, to look up in one go. */
export const peopleOfReports = (rows: readonly AiReportPlatformRow[]): (string | null)[] =>
  rows.flatMap((row) => [row.reporter_user_id, row.status_changed_by]);
