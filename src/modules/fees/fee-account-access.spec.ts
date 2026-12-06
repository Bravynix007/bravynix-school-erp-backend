import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { ScopeService } from '../../platform/tenancy/index.js';
import type { FeePeople } from './fee-people.js';
import { FeeAccountAccess } from './fee-account-access.js';
import type { FeeAccountRepository, FeeAccountRow } from './fee-account.repository.js';
import type { FeeReceiptRepository, FeeReceiptRow } from './fee-receipt.repository.js';

const tx = {} as Tx;
const principal = { personId: 'admin-1' } as Principal;

function build(found?: { institution_id: string }) {
  const requireInstitution = vi.fn<ScopeService['requireInstitution']>().mockResolvedValue({
    institutionId: found?.institution_id,
    tenant: { societyId: 's' },
  } as never);
  const scope = {
    forPrincipal: vi
      .fn<ScopeService['forPrincipal']>()
      .mockResolvedValue({ tenant: { x: 1 } } as never),
    requireInstitution,
  };
  const database = {
    transaction: vi.fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>((_t, work) =>
      work(tx),
    ),
  };
  const accounts = {
    find: vi.fn<FeeAccountRepository['find']>().mockResolvedValue(found as FeeAccountRow),
  };
  const receipts = {
    find: vi.fn<FeeReceiptRepository['find']>().mockResolvedValue(found as FeeReceiptRow),
  };
  const parentContextOfEnrolment = vi
    .fn<FeePeople['parentContextOfEnrolment']>()
    .mockResolvedValue({ tenant: { childIds: ['kid-1'] } } as never);
  const access = new FeeAccountAccess(
    database as unknown as DatabaseService,
    scope as unknown as ScopeService,
    accounts as unknown as FeeAccountRepository,
    receipts as unknown as FeeReceiptRepository,
    { parentContextOfEnrolment } as unknown as FeePeople,
  );
  return { access, scope, accounts, receipts, database, parentContextOfEnrolment };
}

describe('FeeAccountAccess', () => {
  it('opens the Institution of an account, which the caller must reach', async () => {
    const t = build({ institution_id: 'inst-1' });
    const context = await t.access.ofAccount(principal, 'acc-1');
    expect(context.tenant).toEqual({ societyId: 's' });
    expect(t.database.transaction.mock.calls[0]![0]).toEqual({ x: 1 });
    expect(t.accounts.find).toHaveBeenCalledWith(tx, 'acc-1');
    expect(t.scope.requireInstitution).toHaveBeenCalledWith(principal, 'inst-1');
  });

  it('opens the Institution of a receipt in the same way', async () => {
    const t = build({ institution_id: 'inst-2' });
    await t.access.ofReceipt(principal, 'rec-1');
    expect(t.receipts.find).toHaveBeenCalledWith(tx, 'rec-1');
    expect(t.scope.requireInstitution).toHaveBeenCalledWith(principal, 'inst-2');
  });

  it("opens a receipt for the parent of the student it was paid for, through the child's enrolment", async () => {
    const t = build({ institution_id: 'inst-1' });
    t.accounts.find.mockResolvedValue({ student_enrolment_id: 'enrol-1' } as FeeAccountRow);
    t.receipts.find.mockResolvedValue({ fee_account_id: 'acc-1' } as FeeReceiptRow);
    const parent = { personId: 'parent-1', roleCode: 5 } as Principal;
    const context = await t.access.ofReceipt(parent, 'rec-1');
    expect(context.tenant).toEqual({ childIds: ['kid-1'] });
    const find = t.parentContextOfEnrolment.mock.calls[0]![1];
    expect(await find(tx)).toBe('enrol-1');
    expect(t.receipts.find).toHaveBeenCalledWith(tx, 'rec-1');
    expect(t.accounts.find).toHaveBeenCalledWith(tx, 'acc-1');
    expect(t.scope.forPrincipal).not.toHaveBeenCalled();
  });

  it('finds no enrolment for a parent when the receipt or its account cannot be seen', async () => {
    const t = build();
    const parent = { personId: 'parent-1', roleCode: 5 } as Principal;
    await t.access.ofReceipt(parent, 'rec-1');
    const find = t.parentContextOfEnrolment.mock.calls[0]![1];
    expect(await find(tx)).toBeUndefined();
    t.receipts.find.mockResolvedValue({ fee_account_id: 'acc-1' } as FeeReceiptRow);
    t.accounts.find.mockResolvedValue(undefined);
    expect(await find(tx)).toBeUndefined();
  });

  it('is 404 for an account or a receipt the caller cannot see, and asks the scope nothing', async () => {
    const t = build();
    for (const work of [t.access.ofAccount(principal, 'a'), t.access.ofReceipt(principal, 'r')]) {
      await expect(work).rejects.toMatchObject({ status: 404 });
    }
    expect(t.scope.requireInstitution).not.toHaveBeenCalled();
  });
});
