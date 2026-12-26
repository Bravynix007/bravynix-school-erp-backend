import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { isUuid } from '../../common/ids/ids.js';
import { toIstDate } from '../../common/time/clock.js';
import { DatabaseService, updateStamp, type TenantContext } from '../../platform/database/index.js';
import { FileDirectory, FilePurpose } from '../../platform/files/index.js';
import {
  JobRegistry,
  type ClaimedJob,
  type JobHandler,
  type JobLease,
} from '../../platform/jobs/index.js';
import { renderReceiptPdf } from './fee-receipt.pdf.js';
import { FeeReceiptRepository } from './fee-receipt.repository.js';
import type { ReceiptSnapshot } from './fee-receipt.snapshot.js';

/** The kind of job that makes the PDF of a receipt (SDD 11.5). */
export const RENDER_RECEIPT_JOB = 'fees.render_receipt';

/** What the job needs: the receipt, and whether it was queued by a cancel (the PDF is made again, stamped). */
export interface RenderReceiptPayload {
  receiptId: string;
  cancelled: boolean;
}

function payloadOf(job: ClaimedJob): RenderReceiptPayload {
  const { receiptId, cancelled } = (job.payload ?? {}) as Partial<RenderReceiptPayload>;
  if (!isUuid(receiptId) || typeof cancelled !== 'boolean' || !job.institutionId) {
    throw new Error('A receipt job needs a receipt, whether it was cancelled, and an Institution');
  }
  return { receiptId, cancelled };
}

/** The name a parent's phone saves the PDF under. */
export function receiptFileName(receiptNo: string): string {
  return `receipt-${receiptNo.replace(/[^\w.-]+/g, '-')}.pdf`;
}

/**
 * The worker side of a receipt (SDD 11.5, DDD 13.5): draws the PDF from the receipt's frozen snapshot, stores it, and
 * links it to the receipt. A receipt that already has its PDF is skipped, unless a cancel queued this job: then the
 * PDF is drawn again with the cancelled stamp, and the old file is let go. The file's key is made from the job, so a
 * job that is claimed again finds the file it made and does not make another. The receipt is held while it is drawn,
 * so a cancel that arrives in the meantime is seen; the put to the store is bounded (`STORE_TIMEOUT_MS`) so that
 * hold ends before a cancel's lock wait does. The school's logo is read before the receipt is held: the logo a receipt
 * was made with never changes.
 */
@Injectable()
export class ReceiptPdfProcessor implements JobHandler, OnModuleInit {
  readonly kind = RENDER_RECEIPT_JOB;
  private readonly logger = new Logger(ReceiptPdfProcessor.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly receipts: FeeReceiptRepository,
    private readonly files: FileDirectory,
    private readonly registry: JobRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async run(job: ClaimedJob, lease: JobLease): Promise<void> {
    const { receiptId, cancelled } = payloadOf(job);
    const tenant: TenantContext = {
      societyId: job.societyId,
      institutionIds: [job.institutionId!],
    };
    await lease.keep();
    const logoKey = await this.database.transaction(tenant, async (tx) => {
      const receipt = await this.receipts.find(tx, receiptId);
      return this.files.keyOf(tx, receipt?.logo_file_id ?? null);
    });
    const logo = await this.files.read(logoKey);
    await this.database.transaction(tenant, async (tx) => {
      const receipt = await this.receipts.find(tx, receiptId, true);
      if (!receipt) return;
      if (receipt.receipt_pdf_file_id !== null && !cancelled) return;
      const snapshot = receipt.receipt_snapshot as ReceiptSnapshot;
      const stamped = receipt.receipt_status === 0 && receipt.cancelled_at !== null;
      const bytes = await renderReceiptPdf(
        snapshot,
        stamped ? toIstDate(receipt.cancelled_at!) : null,
        logo,
      );
      const fileId = await this.files.storeMade(tx, {
        societyId: receipt.society_id,
        institutionId: receipt.institution_id,
        purpose: FilePurpose.FeeReceiptPdf,
        token: job.id,
        fileName: receiptFileName(receipt.receipt_no),
        bytes,
      });
      if (receipt.receipt_pdf_file_id === fileId) return;
      await this.receipts.update(tx, receipt.id, {
        receipt_pdf_file_id: fileId,
        ...updateStamp(null),
      });
      if (receipt.receipt_pdf_file_id !== null) {
        await this.files.discard(tx, receipt.receipt_pdf_file_id);
      }
    });
  }

  /** The receipt stays "preparing" and the job stays in the failed list, where an admin sees it (DDD 13.5). */
  fail(job: ClaimedJob, reason: string): Promise<void> {
    this.logger.error({ jobId: job.id, reason }, 'A receipt PDF could not be made');
    return Promise.resolve();
  }
}
