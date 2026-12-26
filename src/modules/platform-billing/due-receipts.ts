import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';
import { newId } from '../../common/ids/ids.js';
import { AppConfig } from '../../config/app-config.js';
import type { Tx } from '../../platform/database/index.js';
import { FileDirectory, FilePurpose, type FileLinks } from '../../platform/files/index.js';
import { InstitutionDirectory } from '../../platform/tenancy/index.js';
import type { DueRow } from './due.repository.js';
import { receiptIssuedAt, requirePaid } from './due.rules.js';
import { renderPlatformReceipt } from './platform-receipt.pdf.js';

/**
 * The receipt of a paid due (PRD 9.3): drawn from the due as it is each time it is asked for, so a corrected payment
 * shows at once, and stored only long enough to be opened.
 */
@Injectable()
export class DueReceipts {
  constructor(
    private readonly files: FileDirectory,
    private readonly institutions: InstitutionDirectory,
    private readonly config: AppConfig,
  ) {}

  /**
   * Links to look at the receipt and to save it, in the caller's transaction, which names the due's Institution. 409
   * `INVALID_STATE` for a due that is not Paid; 404 once the receipt is taken back.
   */
  async links(tx: Tx, due: DueRow): Promise<FileLinks> {
    requirePaid(due.due_status);
    if (due.receipt_withdrawn_at !== null) throw AppException.notFound();
    const names = (await this.institutions.names(tx, [due.institution_id])).get(due.institution_id);
    const { env } = this.config;
    const bytes = await renderPlatformReceipt({
      issuer: {
        name: env.RECEIPT_ISSUER_NAME,
        phone: env.RECEIPT_ISSUER_PHONE,
        email: env.RECEIPT_ISSUER_EMAIL,
        address: env.RECEIPT_ISSUER_ADDRESS,
      },
      invoiceNo: due.invoice_no,
      issuedAt: receiptIssuedAt(due),
      societyName: names?.societyName ?? '',
      institutionName: names?.name ?? '',
      periodStartDate: due.period_start_date,
      periodEndDate: due.period_end_date,
      studentCount: due.student_count,
      ratePerStudentAmount: due.rate_per_student_amount,
      baseAmount: due.base_amount,
      adjustmentAmount: due.adjustment_amount,
      adjustmentNote: due.adjustment_note,
      totalAmount: due.total_amount,
      paidDate: due.paid_date!,
      paymentMode: due.payment_mode!,
      paymentReference: due.payment_reference,
    });
    const name = `receipt-${due.invoice_no.replace(/[^\w.-]+/g, '-')}`;
    const fileId = await this.files.storeMade(tx, {
      societyId: due.society_id,
      institutionId: due.institution_id,
      purpose: FilePurpose.PlatformReceiptPdf,
      token: newId(),
      fileName: `${name}.pdf`,
      bytes,
    });
    const links = await this.files.previewAndDownload(
      tx,
      fileId,
      FilePurpose.PlatformReceiptPdf,
      name,
    );
    return links!;
  }
}
