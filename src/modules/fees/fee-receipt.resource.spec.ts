import type { FeeAccountResource } from './fee-read.resource.js';
import type { FeeReceiptRow } from './fee-receipt.repository.js';
import { feeReceiptResource, paymentOutcome } from './fee-receipt.resource.js';

const row = (fields: Partial<FeeReceiptRow> = {}) =>
  ({
    id: 'r1',
    fee_account_id: 'a1',
    receipt_no: 'GVS/2026-27/000001',
    amount: '1000.00',
    paid_date: '2026-05-20',
    payment_mode: 3,
    reference_no: 'UPI-1',
    note: 'Term 1',
    proof_file_id: null,
    receipt_pdf_file_id: null,
    receipt_status: 1,
    cancelled_at: null,
    cancel_reason: null,
    ...fields,
  }) as FeeReceiptRow;

describe('feeReceiptResource', () => {
  it('shows the receipt as the admin keeps it, with its PDF not ready until it is made', () => {
    expect(feeReceiptResource(row())).toEqual({
      id: 'r1',
      feeAccountId: 'a1',
      receiptNo: 'GVS/2026-27/000001',
      amount: '1000.00',
      paidDate: '2026-05-20',
      paymentMode: 3,
      referenceNo: 'UPI-1',
      note: 'Term 1',
      proofFileId: null,
      receiptStatus: 1,
      cancelledAt: null,
      cancelReason: null,
      isPdfReady: false,
    });
    expect(feeReceiptResource(row({ receipt_pdf_file_id: 'f1' })).isPdfReady).toBe(true);
  });

  it('leaves the note, the proof and the cancel reason out of a parent’s receipt', () => {
    const parent = feeReceiptResource(
      row({ proof_file_id: 'p1', receipt_status: 0, cancel_reason: 'Bounced' }),
      true,
    );
    expect(parent).toEqual({
      id: 'r1',
      feeAccountId: 'a1',
      receiptNo: 'GVS/2026-27/000001',
      amount: '1000.00',
      paidDate: '2026-05-20',
      paymentMode: 3,
      referenceNo: 'UPI-1',
      receiptStatus: 0,
      cancelledAt: null,
      isPdfReady: false,
    });
  });

  it('shows who cancelled it, when and why', () => {
    const at = new Date('2026-06-01T05:00:00Z');
    expect(
      feeReceiptResource(row({ receipt_status: 0, cancelled_at: at, cancel_reason: 'Bounced' })),
    ).toMatchObject({ receiptStatus: 0, cancelledAt: at, cancelReason: 'Bounced' });
  });
});

describe('paymentOutcome', () => {
  it('answers the receipt and the summary, the instalments and the version of the account', () => {
    const account = {
      id: 'a1',
      version: 4,
      summary: { paidAmount: '1000.00' },
      instalments: [{ instalmentNo: 1 }],
      breakdown: { lines: [] },
      receipts: [{ id: 'r1' }],
    } as unknown as FeeAccountResource;
    expect(paymentOutcome(row(), account)).toEqual({
      receipt: feeReceiptResource(row()),
      account: {
        summary: { paidAmount: '1000.00' },
        instalments: [{ instalmentNo: 1 }],
        version: 4,
      },
    });
  });
});
