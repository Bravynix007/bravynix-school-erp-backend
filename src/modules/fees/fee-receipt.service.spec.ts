import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import type { Clock } from '../../common/time/clock.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { FeeAccountAccess } from './fee-account-access.js';
import type { FeeAccountPaid } from './fee-account-paid.js';
import type { FeeAccountRepository, FeeAccountRow } from './fee-account.repository.js';
import type { FeeReceiptRepository, FeeReceiptRow } from './fee-receipt.repository.js';
import { FeeReceiptService } from './fee-receipt.service.js';

const tx = {} as Tx;
const principal = { personId: 'admin-1' } as Principal;
const now = new Date('2026-06-01T05:30:00Z');

const receipt = (fields: Partial<FeeReceiptRow> = {}) =>
  ({
    id: 'rec-1',
    society_id: 'soc',
    institution_id: 'inst',
    fee_account_id: 'acc-1',
    receipt_no: 'GVS/2026-27/000001',
    amount: '300.00',
    receipt_status: 1,
    cancelled_at: null,
    cancel_reason: null,
    receipt_pdf_file_id: null,
    ...fields,
  }) as FeeReceiptRow;
const account = (fields: Partial<FeeAccountRow> = {}) =>
  ({
    id: 'acc-1',
    version: 4,
    paid_amount: '800.00',
    total_payable_amount: '1000.00',
    balance_amount: '200.00',
    payment_status: 2,
    academic_year_id: 'year',
    ...fields,
  }) as FeeAccountRow;

function build(
  options: { receipt?: FeeReceiptRow | undefined; account?: FeeAccountRow | undefined } = {},
) {
  const order: string[] = [];
  const row = 'receipt' in options ? options.receipt : receipt();
  const found = 'account' in options ? options.account : account();
  const find = vi.fn<FeeReceiptRepository['find']>((_tx, _id, lock) => {
    order.push(lock ? 'receipt-locked' : 'receipt-read');
    return Promise.resolve(row);
  });
  const update = vi.fn<FeeReceiptRepository['update']>((_tx, _id, changes) => {
    order.push('receipt-cancelled');
    return Promise.resolve({ ...row, ...changes } as FeeReceiptRow);
  });
  const accounts = {
    find: vi.fn<FeeAccountRepository['find']>((_tx, _id, lock) => {
      order.push(lock ? 'account-locked' : 'account-read');
      return Promise.resolve(found);
    }),
    breakdown: vi.fn<FeeAccountRepository['breakdown']>().mockResolvedValue([]),
    instalments: vi.fn<FeeAccountRepository['instalments']>().mockResolvedValue([]),
    receipts: vi.fn<FeeAccountRepository['receipts']>().mockResolvedValue([]),
  };
  const set = vi.fn<FeeAccountPaid['set']>((_tx, _by, held, paid) => {
    order.push('paid-set');
    return Promise.resolve({ ...held, paid_amount: `${paid / 100n}.00` } as FeeAccountRow);
  });
  const audit = { record: vi.fn<AuditService['record']>().mockResolvedValue('audit-1') };
  const database = {
    transaction: vi.fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>((_t, work) =>
      work(tx),
    ),
  };
  const service = new FeeReceiptService(
    database as unknown as DatabaseService,
    {
      ofReceipt: vi.fn<FeeAccountAccess['ofReceipt']>().mockResolvedValue({ tenant: {} } as never),
    } as unknown as FeeAccountAccess,
    accounts as unknown as FeeAccountRepository,
    { find, update } as unknown as FeeReceiptRepository,
    { set } as unknown as FeeAccountPaid,
    audit as unknown as AuditService,
    { todayIst: () => '2026-06-01', now: () => now } as unknown as Clock,
  );
  return { service, order, update, set, audit };
}

const refusal = async (work: Promise<unknown>) => {
  const error = (await work.catch((caught: unknown) => caught)) as AppException;
  expect(error).toBeInstanceOf(AppException);
  return error;
};

describe('FeeReceiptService.one', () => {
  it('answers the receipt as the admin keeps it', async () => {
    const res = await build().service.one(principal, 'rec-1');
    expect(res).toMatchObject({ id: 'rec-1', receiptNo: 'GVS/2026-27/000001', receiptStatus: 1 });
  });

  it('is 404 for a receipt that is gone', async () => {
    expect(
      (await refusal(build({ receipt: undefined }).service.one(principal, 'rec-1'))).status,
    ).toBe(404);
  });
});

describe('FeeReceiptService.cancel', () => {
  it('holds the account before the receipt, takes the amount off, cancels the receipt and audits', async () => {
    const t = build();
    const res = await t.service.cancel(principal, 'rec-1', { reason: '  Cheque bounced ' });
    expect(t.order).toEqual([
      'receipt-read',
      'account-locked',
      'receipt-locked',
      'paid-set',
      'receipt-cancelled',
    ]);
    expect(t.set).toHaveBeenCalledWith(
      tx,
      principal,
      expect.objectContaining({ id: 'acc-1' }),
      50_000n,
    );
    expect(t.update).toHaveBeenCalledWith(tx, 'rec-1', {
      receipt_status: 0,
      cancelled_at: now,
      cancelled_by: 'admin-1',
      cancel_reason: 'Cheque bounced',
      updated_by: 'admin-1',
    });
    expect(res.receipt).toMatchObject({ receiptStatus: 0, cancelReason: 'Cheque bounced' });
    expect(t.audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'fee_receipt.cancelled',
        entityType: 'fee_receipt',
        entityId: 'rec-1',
        before: { receipt_status: 1, paid_amount: '800.00' },
        after: { receipt_status: 0, cancel_reason: 'Cheque bounced', paid_amount: '500.00' },
      }),
    );
  });

  it('is 409 ALREADY_CANCELLED for a receipt that was cancelled, and changes nothing', async () => {
    const t = build({ receipt: receipt({ receipt_status: 0 }) });
    const error = await refusal(t.service.cancel(principal, 'rec-1', { reason: 'Again please' }));
    expect([error.status, error.code]).toEqual([409, 'ALREADY_CANCELLED']);
    expect(t.set).not.toHaveBeenCalled();
    expect(t.update).not.toHaveBeenCalled();
    expect(t.audit.record).not.toHaveBeenCalled();
  });

  it.each([
    ['a receipt that is gone', { receipt: undefined }],
    ['an account that is gone', { account: undefined }],
  ])('is 404 for %s', async (_name, options) => {
    const t = build(options);
    const error = await refusal(t.service.cancel(principal, 'rec-1', { reason: 'No such one' }));
    expect(error.status).toBe(404);
    expect(t.update).not.toHaveBeenCalled();
  });
});
