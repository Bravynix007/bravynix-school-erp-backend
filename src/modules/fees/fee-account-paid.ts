import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { fromCents, toCents } from '../../common/money/money.js';
import { updateStamp, type Tx } from '../../platform/database/index.js';
import { repaid } from './fee-account.rules.js';
import { FeeAccountRepository, type FeeAccountRow } from './fee-account.repository.js';

/**
 * What a payment, or the cancelling of a receipt, does to the account it is held on (PRD 8.4): what the student has
 * paid becomes the new sum, and it fills the instalments again, oldest first. What is owed is not touched. The caller
 * holds the account.
 */
@Injectable()
export class FeeAccountPaid {
  constructor(private readonly accounts: FeeAccountRepository) {}

  async set(
    tx: Tx,
    principal: Principal,
    account: FeeAccountRow,
    paid: bigint,
  ): Promise<FeeAccountRow> {
    const held = await this.accounts.instalments(tx, [account.id]);
    const stamp = updateStamp(principal.personId);
    const planned = repaid(
      held.map((entry) => ({
        instalmentNo: entry.instalment_no,
        dueDate: entry.due_date,
        amountDue: toCents(entry.amount_due),
        overridden: entry.is_amount_overridden,
      })),
      paid,
    );
    await this.accounts.upsertInstalments(
      tx,
      planned
        .map((entry) => ({
          entry,
          before: held.find((row) => row.instalment_no === entry.instalmentNo)!,
        }))
        .filter(({ entry, before }) => toCents(before.amount_paid) !== entry.amountPaid)
        .map(({ entry, before }) => ({
          ...before,
          amount_paid: fromCents(entry.amountPaid),
          ...stamp,
        })),
    );
    return this.accounts.update(tx, account.id, { paid_amount: fromCents(paid), ...stamp });
  }
}
