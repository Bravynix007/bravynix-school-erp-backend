import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { Tx } from '../../platform/database/index.js';
import { FeeAccountPaid } from './fee-account-paid.js';
import type {
  AccountInstalmentRow,
  FeeAccountRepository,
  FeeAccountRow,
} from './fee-account.repository.js';

const tx = {} as Tx;
const principal = { personId: 'admin-1' } as Principal;
const account = { id: 'acc-1', paid_amount: '0.00' } as FeeAccountRow;
const instalment = (no: number, due: string, paid: string, overridden = false) =>
  ({
    instalment_no: no,
    due_date: `2026-0${no + 5}-15`,
    amount_due: due,
    amount_paid: paid,
    is_amount_overridden: overridden,
  }) as AccountInstalmentRow;

function build(held: AccountInstalmentRow[]) {
  const upsertInstalments = vi.fn<FeeAccountRepository['upsertInstalments']>().mockResolvedValue();
  const update = vi.fn<FeeAccountRepository['update']>((_tx, _id, changes) =>
    Promise.resolve({ ...account, ...changes } as FeeAccountRow),
  );
  const accounts = {
    instalments: vi.fn<FeeAccountRepository['instalments']>().mockResolvedValue(held),
    upsertInstalments,
    update,
  };
  return {
    paid: new FeeAccountPaid(accounts as unknown as FeeAccountRepository),
    upsertInstalments,
    update,
  };
}

describe('FeeAccountPaid.set', () => {
  it('writes the new sum and fills the instalments again, oldest first, writing only those that changed', async () => {
    const t = build([
      instalment(1, '500.00', '500.00'),
      instalment(2, '500.00', '200.00', true),
      instalment(3, '500.00', '0.00'),
    ]);
    const updated = await t.paid.set(tx, principal, account, 120_000n);
    expect(updated.paid_amount).toBe('1200.00');
    expect(t.update).toHaveBeenCalledWith(tx, 'acc-1', {
      paid_amount: '1200.00',
      updated_by: 'admin-1',
    });
    expect(t.upsertInstalments).toHaveBeenCalledWith(tx, [
      expect.objectContaining({
        instalment_no: 2,
        amount_paid: '500.00',
        amount_due: '500.00',
        is_amount_overridden: true,
        updated_by: 'admin-1',
      }),
      expect.objectContaining({ instalment_no: 3, amount_paid: '200.00' }),
    ]);
  });

  it('takes what a cancelled receipt had paid off the newest instalments first', async () => {
    const t = build([instalment(1, '500.00', '500.00'), instalment(2, '500.00', '300.00')]);
    await t.paid.set(tx, principal, account, 50_000n);
    expect(t.upsertInstalments).toHaveBeenCalledWith(tx, [
      expect.objectContaining({ instalment_no: 2, amount_paid: '0.00' }),
    ]);
  });

  it('writes no instalment when none changes, and still the sum', async () => {
    const t = build([instalment(1, '500.00', '500.00'), instalment(2, '500.00', '0.00')]);
    await t.paid.set(tx, principal, account, 50_000n);
    expect(t.upsertInstalments).toHaveBeenCalledWith(tx, []);
    expect(t.update).toHaveBeenCalledOnce();
  });
});
