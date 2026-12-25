import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { RoleCode } from '../../common/auth/roles.js';
import { RequestContext } from '../../common/request-context/request-context.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService, PURGE_KEPT_ENTITY_TYPES } from '../audit/index.js';
import { DatabaseService, type TenantContext, type Tx } from '../database/index.js';
import { ExportRegistry } from '../exports/index.js';
import { ObjectStorage } from '../files/index.js';
import { BackgroundMailer, GrantDirectory, PersonDirectory } from '../identity/index.js';
import { JobRegistry, type ClaimedJob, type JobHandler, type JobLease } from '../jobs/index.js';
import {
  DeletionStatus,
  SOCIETY_DEACTIVATED,
  SocietyDeletionRecords,
  type DeletionRow,
} from '../tenancy/index.js';
import { deletionDoneEmail } from './society-deletion-email.js';
import { SocietyDeletionRepository } from './society-deletion.repository.js';
import {
  childrenFirst,
  PURGE_ACCOUNT_BATCH,
  PURGE_FILE_BATCH,
  PURGE_ROW_BATCH,
  PURGE_STEPS,
  purgeRecordKey,
  SOCIETY_PURGE_JOB,
  type PurgeStep,
} from './society-deletion.rules.js';

/** The counts of the purge that are not rows of a table. */
const FILES_REMOVED = 'objects';
const ACCOUNTS_ANONYMISED = 'accounts';

/** One purge as it runs: the Society, who scheduled it, and the job's lease. */
interface Purge {
  societyId: string;
  scheduledBy: string;
  tenant: TenantContext;
  lease: JobLease;
}

/**
 * The worker side of PLT-62 (DDD 14.4): deletes a departed Society's data once its wait is over. Its steps are
 * `PURGE_STEPS`, in order; each is safe to run again, and a run that stopped goes on from the step it was in. The
 * destructive work is done by the `maintenance` functions, one batch a transaction.
 */
@Injectable()
export class SocietyPurgeProcessor implements JobHandler, OnModuleInit {
  readonly kind = SOCIETY_PURGE_JOB;
  private readonly logger = new Logger(SocietyPurgeProcessor.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly records: SocietyDeletionRecords,
    private readonly purge: SocietyDeletionRepository,
    private readonly tables: ExportRegistry,
    private readonly storage: ObjectStorage,
    private readonly grants: GrantDirectory,
    private readonly people: PersonDirectory,
    private readonly audit: AuditService,
    private readonly mailer: BackgroundMailer,
    private readonly registry: JobRegistry,
    private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async run(job: ClaimedJob, lease: JobLease): Promise<void> {
    if (job.startedBy === null) throw new Error('A purge job needs who scheduled the deletion');
    const work: Purge = {
      societyId: job.societyId,
      scheduledBy: job.startedBy,
      tenant: { personId: job.startedBy, roleCode: RoleCode.SuperAdmin, societyId: job.societyId },
      lease,
    };
    await RequestContext.run(
      {
        requestId: job.id,
        language: 'en',
        personId: work.scheduledBy,
        roleCode: RoleCode.SuperAdmin,
        societyId: work.societyId,
      },
      () => this.delete(work),
    );
  }

  /** The Society stays Deleting: the runner queues another job, which goes on from where this one stopped. */
  fail(job: ClaimedJob, reason: string): Promise<void> {
    this.logger.error(
      { jobId: job.id, societyId: job.societyId, reason },
      'A Society purge stopped; it will be tried again',
    );
    return Promise.resolve();
  }

  private async delete(work: Purge): Promise<void> {
    const society = await this.begin(work);
    if (!society) return;
    const steps: Readonly<Record<PurgeStep, () => Promise<void>>> = {
      record: () => this.writeRecord(work, society),
      files: () => this.removeFiles(work),
      accounts: () => this.endAccounts(work),
      records: () => this.deleteRecords(work),
      activityLog: () => this.deleteActivityLog(work),
      finish: () => this.finish(work, society.name),
    };
    for (let done = society.purge_steps_done; done < PURGE_STEPS.length; done++) {
      await work.lease.keep();
      await steps[PURGE_STEPS[done]!]();
      await this.database.transaction(work.tenant, (tx) =>
        this.records.stepsDone(tx, work.societyId, done + 1),
      );
    }
  }

  /**
   * Scheduled and due becomes Deleting, and the Owners' addresses are kept for the last mail: their accounts end
   * before it. `undefined` when there is nothing to do: cancelled, not yet due, or done.
   */
  private begin(work: Purge): Promise<DeletionRow | undefined> {
    return this.database.transaction(work.tenant, async (tx) => {
      const society = await this.records.find(tx, work.societyId, true);
      if (!society) return undefined;
      if (society.deletion_status === DeletionStatus.Deleting) return society;
      const due =
        society.deletion_status === DeletionStatus.Scheduled &&
        society.deletion_due_at! <= this.clock.now();
      if (!due) return undefined;
      const emails = await this.grants.ownerEmails(work.societyId, SOCIETY_DEACTIVATED, tx);
      await this.records.start(tx, work.societyId, this.clock.now(), emails);
      return this.records.find(tx, work.societyId);
    });
  }

  /** Writes what is being purged outside the database first, so a restored database can be purged again. */
  private async writeRecord(work: Purge, society: DeletionRow): Promise<void> {
    const institutions = await this.database.transaction(work.tenant, (tx) =>
      this.records.institutions(tx, work.societyId),
    );
    const record = {
      societyId: work.societyId,
      institutionIds: institutions.map((institution) => institution.id),
      scheduledBy: work.scheduledBy,
      scheduledAt: society.deletion_scheduled_at!.toISOString(),
      startedAt: society.purge_started_at!.toISOString(),
    };
    await this.storage.store(
      purgeRecordKey(work.societyId),
      Buffer.from(JSON.stringify(record)),
      'application/json',
    );
  }

  /** Removes each file's object and then marks its row, batch by batch; a restart goes on with what is left. */
  private async removeFiles(work: Purge): Promise<void> {
    for (;;) {
      const batch = await this.database.transaction(work.tenant, (tx) =>
        this.purge.files(tx, work.societyId, PURGE_FILE_BATCH),
      );
      if (batch.length === 0) return;
      for (const file of batch) await this.storage.remove(file.objectKey);
      await this.database.transaction(work.tenant, async (tx) => {
        const removed = await this.purge.settleFiles(
          tx,
          work.societyId,
          batch.map((file) => file.id),
        );
        await this.records.count(tx, work.societyId, FILES_REMOVED, removed);
      });
      await work.lease.keep();
    }
  }

  /** Ends the accounts that go with the Society, a batch at a time: their own audit entries first. */
  private async endAccounts(work: Purge): Promise<void> {
    let ended: number;
    do {
      await this.inBatches(work, 'audit_logs', PURGE_ROW_BATCH, (tx) =>
        this.purge.purgeAccountLog(tx, work.societyId, PURGE_ACCOUNT_BATCH, PURGE_ROW_BATCH),
      );
      const removed = await this.batch(work, (tx) =>
        this.purge.purgeAccounts(tx, work.societyId, PURGE_ACCOUNT_BATCH),
      );
      ended = removed[ACCOUNTS_ANONYMISED]!;
    } while (ended === PURGE_ACCOUNT_BATCH);
  }

  /**
   * Clears what a tombstone does not keep, then deletes the rows of every table whose purge rule says so, children
   * before parents.
   */
  private async deleteRecords(work: Purge): Promise<void> {
    const ordered = await this.database.transaction(work.tenant, async (tx) => {
      // Before the rows: the logos these name are among the files about to go.
      await this.records.clearProfiles(tx, work.societyId, work.scheduledBy);
      const tables = [...this.tables.purgeRules()].flatMap(([table, rule]) =>
        rule === 'delete' ? [table] : [],
      );
      return childrenFirst(tables, await this.purge.references(tx));
    });
    for (const table of ordered) {
      await this.inBatches(work, table, PURGE_ROW_BATCH, (tx) =>
        this.purge.purgeRows(tx, work.societyId, table, PURGE_ROW_BATCH),
      );
    }
  }

  private async deleteActivityLog(work: Purge): Promise<void> {
    await this.inBatches(work, 'audit_logs', PURGE_ROW_BATCH, (tx) =>
      this.purge.purgeAudit(tx, work.societyId, PURGE_KEPT_ENTITY_TYPES, PURGE_ROW_BATCH),
    );
  }

  /** Repeats a batch of at most `size` rows until one comes back short. */
  private async inBatches(
    work: Purge,
    counted: string,
    size: number,
    step: (tx: Tx) => Promise<number>,
  ): Promise<void> {
    let removed: number;
    do {
      const counts = await this.batch(work, async (tx) => ({ [counted]: await step(tx) }));
      removed = counts[counted]!;
    } while (removed === size);
  }

  /** One batch, in a transaction with its counts, and the lease renewed after it. */
  private async batch(
    work: Purge,
    step: (tx: Tx) => Promise<Record<string, number>>,
  ): Promise<Record<string, number>> {
    const removed = await this.database.transaction(work.tenant, async (tx) => {
      const counts = await step(tx);
      for (const [what, count] of Object.entries(counts)) {
        await this.records.count(tx, work.societyId, what, count);
      }
      return counts;
    });
    await work.lease.keep();
    return removed;
  }

  /** Leaves the tombstones, writes the one audit entry of the purge and tells the Owners. */
  private async finish(work: Purge, societyName: string): Promise<void> {
    const people = await this.people.describe([work.scheduledBy]);
    const emails = await this.database.transaction(work.tenant, async (tx) => {
      const society = await this.records.find(tx, work.societyId, true);
      if (society?.deletion_status !== DeletionStatus.Deleting) return [];
      const {
        [FILES_REMOVED]: files = 0,
        [ACCOUNTS_ANONYMISED]: accounts = 0,
        ...rows
      } = society.purge_counts;
      await this.records.finish(tx, work.societyId, this.clock.now());
      await this.audit.record(tx, {
        action: 'society.purge',
        institutionId: null,
        societyId: work.societyId,
        entityType: 'society',
        entityId: work.societyId,
        actor: {
          userId: work.scheduledBy,
          roleCode: RoleCode.SuperAdmin,
          displayName: people.get(work.scheduledBy)?.displayName ?? null,
        },
        after: {
          deletion_status: DeletionStatus.Deleted,
          filesRemoved: files,
          accountsAnonymised: accounts,
          rows,
        },
      });
      return society.deletion_notice_emails ?? [];
    });
    for (const email of emails) this.mailer.send(deletionDoneEmail(email, societyName));
  }
}
