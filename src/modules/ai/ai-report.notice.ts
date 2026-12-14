import type { EmailMessage } from '../../platform/email/index.js';
import type { Notice } from '../../platform/notifications/index.js';
import { reasonLabel } from './ai-report.rules.js';

/** The category of AI report notices and the screen one opens: the report (DDD 9.8). */
const AI_REPORTS_CATEGORY = 9;
export const AI_REPORT_TARGET = 10;
/** The tab of a notice for one person: "Only for you". */
const ONLY_FOR_YOU = 1;

/** A new report, as far as its notice and its email need it: never the chat, the answer or the child. */
export interface NewReportNews {
  id: string;
  societyId: string;
  institutionId: string;
  institutionName: string;
  societyName: string;
  reason: number;
  createdAt: Date;
}

/**
 * "An assistant answer was reported" to the Owners and Admins in scope (PRD 10). It names the school and the reason
 * and opens the report; the answer and the comment stay on that screen (SDD 18). Its key is the report, so a retry
 * writes nothing twice.
 */
export function aiReportNotice(report: NewReportNews, adminIds: readonly string[]): Notice {
  return {
    societyId: report.societyId,
    institutionId: report.institutionId,
    sourceKey: `ai-report:${report.id}`,
    occurredAt: report.createdAt,
    category: AI_REPORTS_CATEGORY,
    tab: ONLY_FOR_YOU,
    title: 'Assistant answer reported',
    body: `A parent reported an answer of the assistant at ${report.institutionName} (${reasonLabel(report.reason)}). Open AI reports to see it.`,
    senderDisplayName: 'BravyNix',
    target: { type: AI_REPORT_TARGET, id: report.id },
    receivers: adminIds.map((userId) => ({ userId })),
  };
}

/**
 * Tells a Super Admin, who has no phone app, that an answer was reported (PRD 10, 14 Dec 2026). It names the reason
 * and the school; the chat stays in the console.
 */
export function aiReportEmail(to: string, report: NewReportNews): EmailMessage {
  return {
    to,
    template: 'ai-report-new',
    subject: 'An assistant answer was reported',
    text: [
      `A parent reported an answer of the assistant at ${report.institutionName} (${report.societyName}).`,
      '',
      `Reason: ${reasonLabel(report.reason)}`,
      '',
      'Open AI reports in the console to read the chat and decide what to do.',
    ].join('\n'),
    variables: { reason: reasonLabel(report.reason), institution: report.institutionName },
  };
}
