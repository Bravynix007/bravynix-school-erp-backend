import { Injectable, Logger } from '@nestjs/common';
import { RoleCode } from '../../common/auth/roles.js';
import { pause } from '../../common/time/pause.js';
import { Clock } from '../../common/time/clock.js';
import { DatabaseService, type TenantContext } from '../database/index.js';
import { BackgroundMailer, GrantDirectory } from '../identity/index.js';
import { JobQueue } from '../jobs/index.js';
import { DeletionStatus, SOCIETY_DEACTIVATED, SocietyDeletionRecords } from '../tenancy/index.js';
import { deletionReminderEmail } from './society-deletion-email.js';
import {
  REMINDER_DAYS,
  REQUEUE_AFTER_MS,
  RUNNER_INTERVAL_MS,
  SOCIETY_PURGE_JOB,
} from './society-deletion.rules.js';

const PLATFORM: TenantContext = { roleCode: RoleCode.SuperAdmin };

const DAY_MS = 86_400_000;

/**
 * The worker's watch over scheduled deletions: every ten minutes it queues the purge of each Society that is due (or
 * was started and left unfinished) and reminds the Owners a week before. It keeps no state of its own, so a restarted
 * worker misses nothing.
 */
@Injectable()
export class SocietyDeletionRunner {
  private readonly logger = new Logger(SocietyDeletionRunner.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly records: SocietyDeletionRecords,
    private readonly queue: JobQueue,
    private readonly grants: GrantDirectory,
    private readonly mailer: BackgroundMailer,
    private readonly clock: Clock,
  ) {}

  async runUntil(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.tick();
      } catch (error) {
        this.logger.error({ err: error }, 'The look for due deletions stopped');
      }
      await pause(RUNNER_INTERVAL_MS, signal);
    }
  }

  /** One look: queues what is due and sends the reminders that are. */
  async tick(): Promise<void> {
    await this.queueDue();
    await this.remind();
  }

  private async queueDue(): Promise<void> {
    const now = this.clock.now();
    const due = await this.database.transaction(PLATFORM, (tx) => this.records.due(tx, now));
    const retryAfter = new Date(now.getTime() - REQUEUE_AFTER_MS);
    for (const { id, scheduledBy } of due) {
      const tenant: TenantContext = { ...PLATFORM, personId: scheduledBy, societyId: id };
      await this.database.transaction(tenant, async (tx) => {
        // Locked, so two workers looking at once queue one job.
        const society = await this.records.find(tx, id, true);
        if (!society || society.deletion_status === DeletionStatus.None) return;
        if (await this.queue.openOrRecent(tx, id, SOCIETY_PURGE_JOB, retryAfter)) return;
        await this.queue.enqueue(tx, {
          kind: SOCIETY_PURGE_JOB,
          societyId: id,
          institutionId: null,
          startedBy: scheduledBy,
          payload: {},
        });
      });
    }
  }

  private async remind(): Promise<void> {
    const now = this.clock.now();
    const before = new Date(now.getTime() + REMINDER_DAYS * DAY_MS);
    const waiting = await this.database.transaction(PLATFORM, (tx) =>
      this.records.toRemind(tx, before),
    );
    for (const { id } of waiting) {
      const notice = await this.database.transaction({ ...PLATFORM, societyId: id }, async (tx) => {
        if (!(await this.records.markReminded(tx, id, now))) return undefined;
        const society = await this.records.find(tx, id);
        const emails = await this.grants.ownerEmails(id, SOCIETY_DEACTIVATED, tx);
        return { name: society!.name, dueAt: society!.deletion_due_at!, emails };
      });
      for (const email of notice?.emails ?? []) {
        this.mailer.send(deletionReminderEmail(email, notice!.name, notice!.dueAt));
      }
    }
  }
}
