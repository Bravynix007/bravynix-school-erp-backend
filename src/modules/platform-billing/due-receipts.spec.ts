import type { AppException } from '../../common/http/app-exception.js';
import type { AppConfig } from '../../config/app-config.js';
import type { Tx } from '../../platform/database/index.js';
import type { FileDirectory } from '../../platform/files/index.js';
import type {
  InstitutionDirectory,
  InstitutionName,
  SocietyDeletionRecords,
} from '../../platform/tenancy/index.js';
import { DueReceipts } from './due-receipts.js';
import type { DueRow } from './due.repository.js';
import type * as ReceiptPdf from './platform-receipt.pdf.js';
import { renderPlatformReceipt } from './platform-receipt.pdf.js';
import { ReceiptContacts } from './receipt-contacts.js';

vi.mock('./platform-receipt.pdf.js', async (original) => {
  const actual = await original<typeof ReceiptPdf>();
  return {
    ...actual,
    renderPlatformReceipt: vi.fn<typeof actual.renderPlatformReceipt>(actual.renderPlatformReceipt),
  };
});

const tx = {} as Tx;

const paidDue = (overrides: Partial<DueRow> = {}): DueRow =>
  ({
    id: 'due-1',
    society_id: 'society-1',
    institution_id: 'inst-1',
    invoice_no: 'BNX/FY2026-27/0007',
    period_start_date: '2026-04-01',
    period_end_date: '2027-03-31',
    student_count: 300,
    rate_per_student_amount: '50.00',
    base_amount: '15000.00',
    adjustment_amount: '0.00',
    adjustment_note: null,
    total_amount: '15000.00',
    due_status: 2,
    paid_date: '2026-05-10',
    payment_mode: 2,
    payment_reference: null,
    paid_marked_at: new Date('2026-05-10T06:00:00.000Z'),
    receipt_withdrawn_at: null,
    receipt_email: null,
    receipt_phone: null,
    receipt_address: null,
    updated_at: new Date('2026-05-12T06:00:00.000Z'),
    ...overrides,
  }) as DueRow;

function build() {
  const storeMade = vi.fn<FileDirectory['storeMade']>().mockResolvedValue('file-1');
  const links = { previewUrl: 'p', downloadUrl: 'd', contentType: 'application/pdf' };
  const previewAndDownload = vi
    .fn<FileDirectory['previewAndDownload']>()
    .mockResolvedValue(links as never);
  const names = vi.fn<InstitutionDirectory['names']>().mockResolvedValue(
    new Map<string, InstitutionName>([
      [
        'inst-1',
        {
          id: 'inst-1',
          name: 'Green Valley',
          societyId: 'society-1',
          societyName: 'Sunrise Trust',
        },
      ],
    ]),
  );
  const holdBeforePurge = vi
    .fn<SocietyDeletionRecords['holdBeforePurge']>()
    .mockResolvedValue(true);
  const config = {
    env: { RECEIPT_ISSUER_NAME: 'Bravynix', RECEIPT_ISSUER_EMAIL: 'support@bravynix.com' },
  } as unknown as AppConfig;
  const receipts = new DueReceipts(
    { storeMade, previewAndDownload } as unknown as FileDirectory,
    { names } as unknown as InstitutionDirectory,
    { holdBeforePurge } as unknown as SocietyDeletionRecords,
    config,
    new ReceiptContacts(config),
  );
  return { receipts, storeMade, previewAndDownload, holdBeforePurge, links };
}

describe('DueReceipts', () => {
  it('stores a freshly drawn PDF for the Institution of the due and gives its links', async () => {
    const t = build();
    await expect(t.receipts.links(tx, paidDue())).resolves.toBe(t.links);
    await t.receipts.links(tx, paidDue());
    const [first, second] = t.storeMade.mock.calls.map(([, made]) => made);
    expect(first).toMatchObject({
      societyId: 'society-1',
      institutionId: 'inst-1',
      purpose: 16,
      fileName: 'receipt-BNX-FY2026-27-0007.pdf',
    });
    expect(first!.bytes.subarray(0, 5).toString()).toBe('%PDF-');
    // Never the file of an earlier drawing: the due may have changed since.
    expect(second!.token).not.toBe(first!.token);
    expect(t.previewAndDownload).toHaveBeenCalledWith(
      tx,
      'file-1',
      16,
      'receipt-BNX-FY2026-27-0007',
    );
  });

  it.each([
    [
      'the details it was issued with',
      { receipt_email: 'accounts@bravynix.test', receipt_address: '12 MG Road' },
      { email: 'accounts@bravynix.test', address: '12 MG Road' },
    ],
    ['the configured ones when it kept none', {}, { email: 'support@bravynix.com' }],
  ])('prints %s', async (_name, fields, printed) => {
    const t = build();
    await t.receipts.links(tx, paidDue(fields));
    expect(vi.mocked(renderPlatformReceipt).mock.lastCall![0].issuer).toStrictEqual({
      name: 'Bravynix',
      phone: undefined,
      address: undefined,
      ...printed,
    });
  });

  it.each([
    ['not Paid', { due_status: 1 }, 409],
    ['taken back', { receipt_withdrawn_at: new Date() }, 404],
  ])('draws nothing for a due %s', async (_name, fields, status) => {
    const t = build();
    const error = await t.receipts.links(tx, paidDue(fields)).catch((e: unknown) => e);
    expect((error as AppException).status).toBe(status);
    expect(t.storeMade).not.toHaveBeenCalled();
  });

  it('adds no file to a Society whose data is being deleted', async () => {
    const t = build();
    t.holdBeforePurge.mockResolvedValue(false);
    const error = await t.receipts.links(tx, paidDue()).catch((e: unknown) => e);
    expect([(error as AppException).status, (error as AppException).code]).toEqual([
      409,
      'INVALID_STATE',
    ]);
    expect(t.holdBeforePurge).toHaveBeenCalledWith(tx, 'society-1');
    expect(t.storeMade).not.toHaveBeenCalled();
  });
});
