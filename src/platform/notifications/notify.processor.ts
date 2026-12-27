import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { groupBy } from '../../common/collections/group-by.js';
import { DatabaseService, type TenantContext, type Tx } from '../database/index.js';
import { PersonDirectory } from '../identity/index.js';
import { JobRegistry, type ClaimedJob, type JobHandler, type JobLease } from '../jobs/index.js';
import { textIn, writtenIn } from './notice-texts.js';
import { NotificationsRepository } from './notifications.repository.js';
import {
  FANOUT_BATCH,
  ACCOUNT_CATEGORY,
  NOTIFY_JOB,
  noticeOfPayload,
  type NoticePayload,
} from './notifications.rules.js';
import { PushSender, type PushMessage } from './push-sender.js';

/**
 * The worker side of a notice (SDD 11.2): writes it to each receiver's inbox 200 at a time, and sends the push to the
 * phones of the people whose row it added. A job that is claimed again (the worker died, or it stopped on a passing
 * fault) writes no row twice and sends no push twice for a row it already wrote; a push that was never sent because
 * the worker died between the row and the push is not sent later, which a missed push costs less than a repeated one.
 * A push that cannot be sent never fails the job: the inbox is the notice, and the push only points to it.
 * An alert with a template is written to each inbox in that person's language and pushed to each phone in the
 * language its app registered with.
 */
@Injectable()
export class NotifyProcessor implements JobHandler, OnModuleInit {
  readonly kind = NOTIFY_JOB;
  private readonly logger = new Logger(NotifyProcessor.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly repository: NotificationsRepository,
    private readonly sender: PushSender,
    private readonly registry: JobRegistry,
    private readonly people: PersonDirectory,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async run(job: ClaimedJob, lease: JobLease): Promise<void> {
    const notice = noticeOfPayload(job.payload);
    const tenant: TenantContext = {
      societyId: job.societyId,
      institutionIds: job.institutionId ? [job.institutionId] : [],
    };
    for (let from = 0; from < notice.receivers.length; from += FANOUT_BATCH) {
      await lease.keep();
      const receivers = notice.receivers.slice(from, from + FANOUT_BATCH);
      const delivered = await this.database.transaction(tenant, async (tx) => {
        const added: string[] = [];
        for (const group of await this.byLanguage(tx, notice, receivers)) {
          added.push(
            ...(await this.repository.deliver(tx, {
              ...notice,
              ...textIn(notice, group.language),
              societyId: job.societyId,
              institutionId: job.institutionId,
              receivers: group.receivers,
            })),
          );
        }
        return added;
      });
      await this.push(tenant, notice, delivered);
    }
  }

  /** Nothing is left to settle: a notice that could not be written has no record but the job. */
  fail(job: ClaimedJob, reason: string): Promise<void> {
    this.logger.error({ jobId: job.id, reason }, 'A notice could not be delivered');
    return Promise.resolve();
  }

  /** The receivers by the language their row is written in: one group for a notice a person typed. */
  private async byLanguage(
    tx: Tx,
    notice: NoticePayload,
    receivers: NoticePayload['receivers'],
  ): Promise<{ language: string; receivers: NoticePayload['receivers'] }[]> {
    if (!notice.template) return [{ language: 'en', receivers }];
    const chosen = await this.people.preferredLanguages(
      receivers.map((receiver) => receiver.userId),
      tx,
    );
    const groups = groupBy(receivers, (receiver) => writtenIn(chosen.get(receiver.userId) ?? 'en'));
    return [...groups].map(([language, members]) => ({ language, receivers: members }));
  }

  private async push(
    tenant: TenantContext,
    notice: NoticePayload,
    receivers: string[],
  ): Promise<void> {
    try {
      // Settings are read when the push is sent, once for the whole batch, so a switch made after the notice was
      // queued is honoured. The inbox row is written either way (a muted category drops only the push).
      const wanted = await this.database.transaction(tenant, async (tx) => {
        if (notice.category === ACCOUNT_CATEGORY) return receivers;
        const muted = new Set(await this.repository.mutedUsers(tx, notice.category, receivers));
        return receivers.filter((receiver) => !muted.has(receiver));
      });
      const devices = await this.database.transaction(tenant, (tx) =>
        this.repository.devicesOf(tx, wanted),
      );
      if (devices.length === 0) return;
      const messages: PushMessage[] = devices.map((device) => ({
        token: device.fcm_token,
        platform: device.platform,
        language: device.app_language,
        ...textIn(notice, device.app_language),
      }));
      const outcomes = await this.sender.send(messages);
      const invalid = messages
        .filter((_message, index) => outcomes[index] === 'invalid_token')
        .map((message) => message.token);
      await this.database.transaction(tenant, (tx) => this.repository.removeDevices(tx, invalid));
    } catch (error) {
      this.logger.warn({ err: error }, 'The push of a notice could not be sent');
    }
  }
}
