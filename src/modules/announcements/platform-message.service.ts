import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { authorOf, type AuthorRef } from '../../common/http/author-stamps.js';
import { ResultCode } from '../../common/http/error-codes.js';
import { newId } from '../../common/ids/ids.js';
import { pageMeta, pageOffset } from '../../common/pagination/pagination.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService } from '../../platform/audit/index.js';
import { DatabaseService, platformTenant, type Tx } from '../../platform/database/index.js';
import { IdempotencyService } from '../../platform/idempotency/index.js';
import { PersonDirectory } from '../../platform/identity/index.js';
import { MAX_RECEIVERS, Notifications } from '../../platform/notifications/index.js';
import { InstitutionDirectory } from '../../platform/tenancy/index.js';
import { AnnouncementPeople } from './announcement-people.js';
import type {
  ListPlatformMessagesQueryDto,
  SendPlatformMessageDto,
} from './platform-message.dto.js';
import {
  PlatformMessageRepository,
  type PlatformMessageRow,
} from './platform-message.repository.js';
import {
  PlatformAudience,
  platformMessageNotice,
  type PlatformMessageFields,
} from './platform-message.rules.js';

/** The name the idempotency store keeps with a message (API design 14.5). */
const SEND_OPERATION = 'platform_messages.send';

/** What PLT-55 answers: the message, and how many people it is going to, each counted once. */
export interface SentPlatformMessage {
  id: string;
  recipientCount: number;
}

/** A message as PLT-56 lists it. */
export interface PlatformMessageResource {
  id: string;
  audienceType: number;
  title: string;
  body: string;
  recipientCount: number;
  createdBy: AuthorRef;
  createdAt: string;
}

/** Who is to be told in one Society. */
interface SocietyReceivers {
  societyId: string;
  institutionIds: string[];
  userIds: string[];
}

/**
 * PLT-55 and PLT-56 (API design 10.4k): a Super Admin's one-way message to the people of every active school. The
 * message is recorded once, then the notice of each Society is queued in that Society's own transaction. Should
 * that stop part way, a retry with the same `Idempotency-Key` queues them again and nobody is told twice, because
 * every notice of a message has the same key and time.
 */
@Injectable()
export class PlatformMessageService {
  constructor(
    private readonly database: DatabaseService,
    private readonly repository: PlatformMessageRepository,
    private readonly institutions: InstitutionDirectory,
    private readonly people: AnnouncementPeople,
    private readonly persons: PersonDirectory,
    private readonly idempotency: IdempotencyService,
    private readonly notifications: Notifications,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** PLT-55: 202 `SENDING`. */
  async send(
    principal: Principal,
    key: string | string[] | undefined,
    body: SendPlatformMessageDto,
  ): Promise<ApiResult<SentPlatformMessage>> {
    const tenant = platformTenant(principal);
    const societies = await this.receivers(principal, body.audienceType as PlatformAudience);
    const recipientCount = new Set(societies.flatMap((society) => society.userIds)).size;
    const answer = await this.idempotency.run(
      { tenant, key, operation: SEND_OPERATION, request: body },
      async (tx) => {
        const id = newId();
        await this.repository.insert(tx, {
          id,
          created_at: this.clock.now(),
          created_by: principal.personId,
          audience_type: body.audienceType,
          title: body.title,
          body: body.body,
          recipient_count: recipientCount,
        });
        await this.audit.record(tx, {
          action: 'platform_message.send',
          entityType: 'platform_message',
          entityId: id,
          societyId: null,
          institutionId: null,
          after: { audienceType: body.audienceType, title: body.title, recipientCount },
        });
        return {
          result: ApiResult.accepted({ id, recipientCount }, ResultCode.SENDING),
          resourceId: id,
        };
      },
    );
    await this.queue(principal, answer.data.id, societies);
    return answer;
  }

  /** PLT-56: what has been sent, newest first. */
  list(
    principal: Principal,
    query: ListPlatformMessagesQueryDto,
  ): Promise<ApiResult<PlatformMessageResource[]>> {
    return this.database.transaction(platformTenant(principal), async (tx) => {
      const { rows, total } = await this.repository.page(
        tx,
        query.limit,
        pageOffset(query.page, query.limit),
      );
      const authors = await this.persons.describe(
        [...new Set(rows.map((row) => row.created_by))],
        tx,
      );
      return ApiResult.list(
        rows.map((row) => resourceOf(row, authors)),
        pageMeta(query.page, query.limit, total),
      );
    });
  }

  /** The people of each active Society the audience names, read as that Society so its blocks are honoured. */
  private async receivers(
    principal: Principal,
    audience: PlatformAudience,
  ): Promise<SocietyReceivers[]> {
    const societies = await this.database.transaction(platformTenant(principal), (tx) =>
      this.institutions.activeSocieties(tx),
    );
    const found: SocietyReceivers[] = [];
    for (const { societyId, institutionIds } of societies) {
      const userIds = await this.database.transaction(
        platformTenant(principal, societyId, institutionIds),
        (tx) => this.receiversOf(tx, societyId, institutionIds, audience),
      );
      found.push({ societyId, institutionIds, userIds });
    }
    return found;
  }

  private async receiversOf(
    tx: Tx,
    societyId: string,
    institutionIds: readonly string[],
    audience: PlatformAudience,
  ): Promise<string[]> {
    const found = new Set(await this.people.ownerUserIds(tx, societyId));
    if (audience === PlatformAudience.Owners) return [...found];
    const add = (userIds: readonly string[]) => {
      for (const userId of userIds) found.add(userId);
    };
    for (const institutionId of institutionIds) {
      add(await this.people.adminUserIds(tx, societyId, institutionId));
      add(await this.people.teacherUserIds(tx, institutionId));
      if (audience === PlatformAudience.Everyone) {
        add(await this.people.parentUserIds(tx, institutionId));
      }
    }
    return [...found];
  }

  /** Queues each Society's notice, in as many parts as the notice limit needs. */
  private async queue(
    principal: Principal,
    messageId: string,
    societies: readonly SocietyReceivers[],
  ): Promise<void> {
    const message = await this.database.transaction(platformTenant(principal), (tx) =>
      this.repository.find(tx, messageId),
    );
    const fields: PlatformMessageFields = {
      id: messageId,
      title: message!.title,
      body: message!.body,
      occurredAt: message!.created_at,
    };
    for (const { societyId, institutionIds, userIds } of societies) {
      await this.database.transaction(
        platformTenant(principal, societyId, institutionIds),
        async (tx) => {
          for (let from = 0; from < userIds.length; from += MAX_RECEIVERS) {
            await this.notifications.notify(
              tx,
              platformMessageNotice(fields, societyId, userIds.slice(from, from + MAX_RECEIVERS)),
              principal.personId,
            );
          }
        },
      );
    }
  }
}

function resourceOf(
  row: PlatformMessageRow,
  authors: ReadonlyMap<string, AuthorRef>,
): PlatformMessageResource {
  return {
    id: row.id,
    audienceType: row.audience_type,
    title: row.title,
    body: row.body,
    recipientCount: row.recipient_count,
    createdBy: authorOf(row.created_by, authors),
    createdAt: row.created_at.toISOString(),
  };
}
