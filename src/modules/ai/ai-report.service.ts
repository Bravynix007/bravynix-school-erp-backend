import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { newId } from '../../common/ids/ids.js';
import { requireVersion } from '../../common/http/require-version.js';
import { cursorMeta, decodeCursor } from '../../common/pagination/pagination.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService, type AuditValues } from '../../platform/audit/index.js';
import {
  DatabaseService,
  isDuplicateOn,
  platformTenant,
  type TenantContext,
} from '../../platform/database/index.js';
import {
  AccountStatus,
  BackgroundMailer,
  GrantDirectory,
  PersonDirectory,
} from '../../platform/identity/index.js';
import { Notifications } from '../../platform/notifications/index.js';
import { ChildContexts, InstitutionDirectory, ScopeService } from '../../platform/tenancy/index.js';
import { AiChatRepository } from './ai-chat.repository.js';
import type {
  AiReportsPageQueryDto,
  ChangeAiReportStatusDto,
  PlatformAiReportsQueryDto,
  ReportAnswerDto,
} from './ai-report.dto.js';
import { aiReportEmail, aiReportNotice } from './ai-report.notice.js';
import { AiReportRepository, type AiReportPlatformRow } from './ai-report.repository.js';
import {
  aiReportResource,
  peopleOfReports,
  platformAiReportResource,
  type AiReportResource,
  type PlatformAiReportDetail,
  type PlatformAiReportResource,
} from './ai-report.resource.js';
import {
  chatCopyUpTo,
  requireComment,
  requireMove,
  requireResolutionNote,
} from './ai-report.rules.js';
import { AiReportStatus } from './ai.rules.js';

/** What the audit log keeps of a report: never the answer, the comment or the chat (SDD 18). */
const auditView = (row: AiReportPlatformRow): AuditValues => ({
  report_status: row.report_status,
  resolution_note: row.resolution_note,
  chat_purged_at: row.chat_purged_at,
});

/**
 * AI-04 to AI-06 and PLT-34 to PLT-36 (API design 10.25, 10.28; PRD 7.15): a parent reports an answer with the day's
 * chat copied into the report; the Owners and Admins in scope read the report without the chat (D7); Super Admin
 * alone reads the chat and moves the status, and resolving clears the chat and the answer in the same transaction.
 */
@Injectable()
export class AiReportService {
  constructor(
    private readonly database: DatabaseService,
    private readonly children: ChildContexts,
    private readonly scopes: ScopeService,
    private readonly chat: AiChatRepository,
    private readonly reports: AiReportRepository,
    private readonly institutions: InstitutionDirectory,
    private readonly people: PersonDirectory,
    private readonly grants: GrantDirectory,
    private readonly notifications: Notifications,
    private readonly mailer: BackgroundMailer,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /**
   * AI-04: 404 for a child that is not theirs or a message that is not an answer in today's chat of the caller about
   * the child (yesterday's is already gone); 409 `ALREADY_REPORTED`. The chat up to the answer is copied into the
   * report and kept until Super Admin resolves it. The notice to the Owners and Admins in scope is queued in the same
   * transaction; the email to every Super Admin follows the commit.
   */
  async report(
    principal: Principal,
    body: ReportAnswerDto,
  ): Promise<ApiResult<{ id: string; reportStatus: number; createdAt: string }>> {
    requireComment(body.reason, body.comment);
    const context = await this.children.of(principal, body.studentId);
    const today = this.clock.todayIst();
    const school: TenantContext = {
      ...context.tenant,
      societyId: context.societyId,
      institutionIds: [context.institutionId],
    };
    // Asked before the transaction opens: the reads take connections of their own.
    const admins = await this.grants.adminIdsOf(context.societyId, context.institutionId);
    const reportId = newId();
    let created: { created_at: Date };
    let news: Parameters<typeof aiReportNotice>[0];
    try {
      ({ created, news } = await this.database.transaction(school, async (tx) => {
        if (await this.reports.reported(tx, principal.personId, body.messageId)) {
          throw AppException.conflict(ErrorCode.ALREADY_REPORTED);
        }
        const messages = await this.chat.messagesOn(tx, body.studentId, principal.personId, today);
        const copy = chatCopyUpTo(messages, body.messageId);
        if (copy === undefined) throw AppException.notFound();
        const row = await this.reports.insert(tx, {
          id: reportId,
          societyId: context.societyId,
          institutionId: context.institutionId,
          studentId: body.studentId,
          reporterUserId: principal.personId,
          reportedMessageId: body.messageId,
          reportedAnswer: copy.at(-1)!.content,
          chatCopy: copy,
          reason: body.reason,
          comment: body.comment ?? null,
        });
        const names = await this.institutions.names(tx, [context.institutionId]);
        const name = names.get(context.institutionId);
        const made = {
          id: reportId,
          societyId: context.societyId,
          institutionId: context.institutionId,
          institutionName: name?.name ?? '',
          societyName: name?.societyName ?? '',
          reason: body.reason,
          createdAt: row.created_at,
        };
        await this.notifications.notify(tx, aiReportNotice(made, admins), principal.personId);
        return { created: row, news: made };
      }));
    } catch (error) {
      // Two taps at once: the second finds the first's row only when it commits.
      if (isDuplicateOn(error, 'uq_ai_reports_message')) {
        throw AppException.conflict(ErrorCode.ALREADY_REPORTED);
      }
      throw error;
    }
    await this.emailSuperAdmins(news);
    return ApiResult.created({
      id: reportId,
      reportStatus: AiReportStatus.new,
      createdAt: created.created_at.toISOString(),
    });
  }

  /** AI-05: the reports in the caller's scope, newest first, by cursor; never the chat copy. */
  async list(
    principal: Principal,
    query: AiReportsPageQueryDto,
  ): Promise<ApiResult<AiReportResource[]>> {
    const scope = await this.scopes.forPrincipal(principal);
    if (query.institutionId !== undefined) {
      await this.scopes.requireInstitution(principal, query.institutionId);
    }
    const filters = {
      reportStatus: query.reportStatus ?? null,
      institutionId: query.institutionId ?? null,
    };
    const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor, filters);
    return this.database.transaction(scope.tenant, async (tx) => {
      const rows = await this.reports.scopePage(
        tx,
        { reportStatus: query.reportStatus, institutionId: query.institutionId },
        after,
        query.limit,
      );
      const { items, meta } = cursorMeta(rows, query.limit, filters);
      const names = await this.institutions.names(tx, [
        ...new Set(items.map((row) => row.institution_id)),
      ]);
      return ApiResult.list(
        items.map((row) => aiReportResource(row, names)),
        meta,
      );
    });
  }

  /** AI-06: one report in scope; 404 for any other. */
  async get(principal: Principal, reportId: string): Promise<AiReportResource> {
    const scope = await this.scopes.forPrincipal(principal);
    return this.database.transaction(scope.tenant, async (tx) => {
      const row = await this.reports.scopeOne(tx, reportId);
      if (!row) throw AppException.notFound();
      const names = await this.institutions.names(tx, [row.institution_id]);
      return aiReportResource(row, names);
    });
  }

  /** PLT-34: every report, newest first, by cursor; the chat copy is left to PLT-35. */
  async platformList(
    principal: Principal,
    query: PlatformAiReportsQueryDto,
  ): Promise<ApiResult<PlatformAiReportResource[]>> {
    const filters = {
      reportStatus: query.reportStatus ?? null,
      societyId: query.societyId ?? null,
      institutionId: query.institutionId ?? null,
    };
    const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor, filters);
    const { items, meta, names, people } = await this.database.transaction(
      platformTenant(principal),
      async (tx) => {
        const rows = await this.reports.platformPage(
          tx,
          {
            reportStatus: query.reportStatus,
            societyId: query.societyId,
            institutionId: query.institutionId,
          },
          after,
          query.limit,
        );
        const page = cursorMeta(rows, query.limit, filters);
        return {
          ...page,
          names: await this.institutions.names(tx, [
            ...new Set(page.items.map((row) => row.institution_id)),
          ]),
          people: await this.people.describe(peopleOfReports(page.items), tx),
        };
      },
    );
    return ApiResult.list(
      items.map((row) => platformAiReportResource(row, names, people)),
      meta,
    );
  }

  /** PLT-35: one report with the chat copy (until it is resolved); 404 for an unknown one. */
  async platformGet(principal: Principal, reportId: string): Promise<PlatformAiReportDetail> {
    const { row, names } = await this.database.transaction(
      platformTenant(principal),
      async (tx) => {
        const found = await this.reports.platformOne(tx, reportId);
        if (!found) throw AppException.notFound();
        return { row: found, names: await this.institutions.names(tx, [found.institution_id]) };
      },
    );
    const people = await this.people.describe(peopleOfReports([row]));
    return { ...platformAiReportResource(row, names, people), chatCopy: row.chat_copy };
  }

  /**
   * PLT-36: In review or Resolved; Resolved needs a note and clears the answer and the chat copy in the same
   * transaction, and is final (409 `INVALID_STATE`); 409 `VERSION_CONFLICT` for a stale screen. Audited.
   */
  async changeStatus(
    principal: Principal,
    reportId: string,
    body: ChangeAiReportStatusDto,
  ): Promise<PlatformAiReportDetail> {
    requireResolutionNote(body.reportStatus, body.resolutionNote);
    // The Society and Institution are only known once the report is read; the write then opens a transaction that
    // names both, as the audit policy needs.
    const known = await this.database.transaction(platformTenant(principal), async (tx) => {
      const found = await this.reports.platformOne(tx, reportId);
      if (!found) throw AppException.notFound();
      return found;
    });
    const tenant = platformTenant(principal, known.society_id, [known.institution_id]);
    const { row, names } = await this.database.transaction(tenant, async (tx) => {
      const current = await this.reports.platformOne(tx, reportId, true);
      if (!current) throw AppException.notFound();
      requireVersion(current, body.version);
      requireMove(current.report_status, body.reportStatus);
      await this.reports.changeStatus(tx, reportId, {
        reportStatus: body.reportStatus,
        resolutionNote: body.resolutionNote ?? null,
        at: this.clock.now(),
        by: principal.personId,
      });
      const updated = (await this.reports.platformOne(tx, reportId))!;
      await this.audit.record(tx, {
        action: 'ai_report.change_status',
        societyId: updated.society_id,
        institutionId: updated.institution_id,
        entityType: 'ai_report',
        entityId: reportId,
        before: auditView(current),
        after: auditView(updated),
      });
      return { row: updated, names: await this.institutions.names(tx, [updated.institution_id]) };
    });
    const people = await this.people.describe(peopleOfReports([row]));
    return { ...platformAiReportResource(row, names, people), chatCopy: row.chat_copy };
  }

  private async emailSuperAdmins(news: Parameters<typeof aiReportEmail>[1]): Promise<void> {
    const admins = (await this.grants.superAdmins()).filter(
      (admin) => admin.accountStatus === AccountStatus.Active,
    );
    for (const admin of admins) this.mailer.send(aiReportEmail(admin.email, news));
  }
}

/** What PLT-01 counts: the reports no Super Admin has resolved yet. */
@Injectable()
export class AiReportFigures {
  constructor(private readonly reports: AiReportRepository) {}

  open(tx: Parameters<AiReportRepository['openCount']>[0]): Promise<number> {
    return this.reports.openCount(tx);
  }
}
