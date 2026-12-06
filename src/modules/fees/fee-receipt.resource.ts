import type { FeeAccountResource } from './fee-read.resource.js';
import type { FeeReceiptRow } from './fee-receipt.repository.js';

/** A receipt as the admin sees it (API design 10.20, 10.21). The note and the reason are the admin's, never a parent's. */
export interface FeeReceiptResource {
  id: string;
  feeAccountId: string;
  receiptNo: string;
  amount: string;
  paidDate: string;
  paymentMode: number;
  referenceNo: string | null;
  note: string | null;
  proofFileId: string | null;
  /** 1 Active, 0 Cancelled. */
  receiptStatus: number;
  cancelledAt: Date | null;
  cancelReason: string | null;
  isPdfReady: boolean;
}

export function feeReceiptResource(row: FeeReceiptRow): FeeReceiptResource {
  return {
    id: row.id,
    feeAccountId: row.fee_account_id,
    receiptNo: row.receipt_no,
    amount: row.amount,
    paidDate: row.paid_date,
    paymentMode: row.payment_mode,
    referenceNo: row.reference_no,
    note: row.note,
    proofFileId: row.proof_file_id,
    receiptStatus: row.receipt_status,
    cancelledAt: row.cancelled_at,
    cancelReason: row.cancel_reason,
    isPdfReady: row.receipt_pdf_file_id !== null,
  };
}

/** What a payment or a cancelling answers: the receipt, and the account's new summary, instalments and version. */
export interface PaymentOutcome {
  receipt: FeeReceiptResource;
  account: Pick<FeeAccountResource, 'summary' | 'instalments' | 'version'>;
}

export function paymentOutcome(
  receipt: FeeReceiptRow,
  account: FeeAccountResource,
): PaymentOutcome {
  return {
    receipt: feeReceiptResource(receipt),
    account: {
      summary: account.summary,
      instalments: account.instalments,
      version: account.version,
    },
  };
}
