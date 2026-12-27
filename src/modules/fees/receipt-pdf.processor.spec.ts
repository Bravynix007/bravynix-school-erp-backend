import { Logger } from '@nestjs/common';
import { png } from '../../../test/support/images.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { FileDirectory } from '../../platform/files/index.js';
import type { ClaimedJob, JobLease, JobRegistry } from '../../platform/jobs/index.js';
import type { FeeReceiptRepository, FeeReceiptRow } from './fee-receipt.repository.js';
import type { ReceiptSnapshot } from './fee-receipt.snapshot.js';
import {
  RENDER_RECEIPT_JOB,
  ReceiptPdfProcessor,
  receiptFileName,
} from './receipt-pdf.processor.js';

const tx = {} as Tx;
const RECEIPT = '22222222-2222-4222-8222-222222222222';
const snapshot: ReceiptSnapshot = {
  institution: { name: 'Green Valley', code: 'GVS' },
  student: { name: 'Diya Rao', admissionNo: 'A-1', className: '9th Grade', sectionName: 'A' },
  academicYear: '2026-27',
  receiptNo: 'GVS/2026-27/000007',
  amount: '300.00',
  paidDate: '2026-06-01',
  paymentMode: 1,
  referenceNo: null,
  totalPayableAmount: '1000.00',
  paidAmount: '300.00',
  balanceAmount: '700.00',
};
const receipt = (fields: Partial<FeeReceiptRow> = {}) =>
  ({
    id: RECEIPT,
    society_id: 'soc',
    institution_id: 'inst',
    receipt_no: 'GVS/2026-27/000007',
    receipt_snapshot: snapshot,
    receipt_status: 1,
    receipt_pdf_file_id: null,
    logo_file_id: null,
    cancelled_at: null,
    ...fields,
  }) as FeeReceiptRow;
const job = (payload: unknown = { receiptId: RECEIPT, cancelled: false }): ClaimedJob => ({
  id: 'job-1',
  kind: RENDER_RECEIPT_JOB,
  societyId: 'soc',
  institutionId: 'inst',
  startedBy: 'admin-1',
  payload,
  attempts: 1,
});
const lease: JobLease = { keep: () => Promise.resolve() };

function build(found: FeeReceiptRow | undefined, fileId = 'file-new') {
  const order: string[] = [];
  const find = vi.fn<FeeReceiptRepository['find']>((_tx, _id, held) => {
    order.push(held ? 'receipt-locked' : 'receipt-read');
    return Promise.resolve(found);
  });
  const update = vi.fn<FeeReceiptRepository['update']>(() => {
    order.push('receipt-linked');
    return Promise.resolve({} as FeeReceiptRow);
  });
  const storeMade = vi.fn<FileDirectory['storeMade']>(() => {
    order.push('file-stored');
    return Promise.resolve(fileId);
  });
  const discard = vi.fn<FileDirectory['discard']>(() => {
    order.push('old-file-let-go');
    return Promise.resolve();
  });
  let open = false;
  const transaction = vi.fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>(
    async (_t, work) => {
      open = true;
      const result = await work(tx);
      open = false;
      return result;
    },
  );
  const keyOf = vi.fn<FileDirectory['keyOf']>((_tx, id) =>
    Promise.resolve(id === null ? null : `key-${id}`),
  );
  const read = vi.fn<FileDirectory['read']>((key) => {
    if (key === null) return Promise.resolve(null);
    order.push(open ? 'logo-read-with-the-receipt-held' : 'logo-read');
    return Promise.resolve(png());
  });
  const register = vi.fn<JobRegistry['register']>();
  const processor = new ReceiptPdfProcessor(
    { transaction } as unknown as DatabaseService,
    { find, update } as unknown as FeeReceiptRepository,
    { storeMade, discard, keyOf, read } as unknown as FileDirectory,
    { register } as unknown as JobRegistry,
  );
  return { processor, order, update, storeMade, discard, keyOf, transaction, register };
}

describe('ReceiptPdfProcessor', () => {
  it('registers itself for its kind of job when the module starts', () => {
    const t = build(receipt());
    t.processor.onModuleInit();
    expect(t.register).toHaveBeenCalledWith(t.processor);
    expect(t.processor.kind).toBe('fees.render_receipt');
  });

  it('draws the PDF from the snapshot, stores it under the job, and links it to the receipt it holds', async () => {
    const t = build(receipt());
    await t.processor.run(job(), lease);
    expect(t.transaction.mock.calls[0]![0]).toEqual({ societyId: 'soc', institutionIds: ['inst'] });
    expect(t.order).toEqual(['receipt-read', 'receipt-locked', 'file-stored', 'receipt-linked']);
    const made = t.storeMade.mock.calls[0]![1];
    expect(made).toMatchObject({
      societyId: 'soc',
      institutionId: 'inst',
      purpose: 8,
      token: 'job-1',
      fileName: 'receipt-GVS-2026-27-000007.pdf',
    });
    expect(made.bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(t.update).toHaveBeenCalledWith(tx, RECEIPT, {
      receipt_pdf_file_id: 'file-new',
      updated_by: null,
    });
    expect(t.discard).not.toHaveBeenCalled();
  });

  it('skips a receipt that has its PDF already, when the job was not queued by a cancel', async () => {
    const t = build(receipt({ receipt_pdf_file_id: 'file-old' }));
    await t.processor.run(job(), lease);
    expect(t.storeMade).not.toHaveBeenCalled();
    expect(t.update).not.toHaveBeenCalled();
  });

  it('does nothing for a receipt that is not there', async () => {
    const t = build(undefined);
    await t.processor.run(job(), lease);
    expect(t.storeMade).not.toHaveBeenCalled();
  });

  it('draws the logo the receipt was made with, read from the store before the receipt is held', async () => {
    const drawn = build(receipt({ logo_file_id: 'logo-1' }));
    await drawn.processor.run(job(), lease);
    expect(drawn.keyOf).toHaveBeenCalledWith(tx, 'logo-1');
    expect(drawn.order.slice(0, 3)).toEqual(['receipt-read', 'logo-read', 'receipt-locked']);
    expect(drawn.storeMade.mock.calls[0]![1].bytes.toString('latin1')).toContain('/Subtype /Image');

    const plain = build(receipt());
    await plain.processor.run(job(), lease);
    expect(plain.order).not.toContain('logo-read');
    expect(plain.storeMade.mock.calls[0]![1].bytes.toString('latin1')).not.toContain(
      '/Subtype /Image',
    );
  });

  it('after a cancel draws the PDF again with the stamp, links the new file and lets the old one go', async () => {
    const cancelledAt = new Date('2026-06-02T08:00:00Z');
    const t = build(
      receipt({ receipt_status: 0, cancelled_at: cancelledAt, receipt_pdf_file_id: 'file-old' }),
    );
    await t.processor.run(job({ receiptId: RECEIPT, cancelled: true }), lease);
    expect(t.order).toEqual([
      'receipt-read',
      'receipt-locked',
      'file-stored',
      'receipt-linked',
      'old-file-let-go',
    ]);
    expect(t.discard).toHaveBeenCalledWith(tx, 'file-old');
    const plain = build(receipt());
    await plain.processor.run(job(), lease);
    expect(t.storeMade.mock.calls[0]![1].bytes.length).toBeGreaterThan(
      plain.storeMade.mock.calls[0]![1].bytes.length,
    );
  });

  it('draws a cancelled receipt with the stamp even when the job is the first one to run', async () => {
    const t = build(receipt({ receipt_status: 0, cancelled_at: new Date('2026-06-02T08:00:00Z') }));
    await t.processor.run(job(), lease);
    const plain = build(receipt());
    await plain.processor.run(job(), lease);
    expect(t.storeMade.mock.calls[0]![1].bytes.length).toBeGreaterThan(
      plain.storeMade.mock.calls[0]![1].bytes.length,
    );
  });

  it('changes nothing when a job that is claimed again finds the file it made already linked', async () => {
    const t = build(receipt({ receipt_pdf_file_id: 'file-new' }), 'file-new');
    await t.processor.run(job({ receiptId: RECEIPT, cancelled: true }), lease);
    expect(t.update).not.toHaveBeenCalled();
    expect(t.discard).not.toHaveBeenCalled();
  });

  it.each([
    ['no receipt', {}],
    ['a receipt that is not an ID', { receiptId: 'x', cancelled: false }],
    ['no word on a cancel', { receiptId: RECEIPT }],
    ['nothing at all', null],
  ])('refuses a job with %s, so it is tried again and then failed', async (_name, payload) => {
    await expect(build(receipt()).processor.run(job(payload), lease)).rejects.toThrow(
      /needs a receipt/,
    );
  });

  it('refuses a job that names no Institution', async () => {
    await expect(
      build(receipt()).processor.run({ ...job(), institutionId: null }, lease),
    ).rejects.toThrow(/needs a receipt/);
  });

  it('leaves the receipt "preparing" when the job fails for good, and says so in the log', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await expect(
      build(receipt()).processor.fail(job(), 'UNEXPECTED_ERROR'),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      { jobId: 'job-1', reason: 'UNEXPECTED_ERROR' },
      'A receipt PDF could not be made',
    );
    error.mockRestore();
  });

  it('names the file after the receipt, with nothing a file name cannot hold', () => {
    expect(receiptFileName('GVS/2026-27/000007')).toBe('receipt-GVS-2026-27-000007.pdf');
    expect(receiptFileName('A B/2026/000001')).toBe('receipt-A-B-2026-000001.pdf');
  });
});
