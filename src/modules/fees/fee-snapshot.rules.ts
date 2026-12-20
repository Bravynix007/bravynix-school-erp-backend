import { toCents } from '../../common/money/money.js';

/** The fees of an Institution for its current year, on the Owner's and the Admin's home (API design 10.27). */
export interface FeesSnapshot {
  /** Two-decimal strings, as every money amount. */
  total: string;
  collected: string;
  pending: string;
  /** Collected over total, one decimal; `null` while no account is billed. */
  collectedPercent: number | null;
}

/** The snapshot told from the sums of the open accounts. */
export function feesSnapshot(totals: {
  total: string;
  paid: string;
  pending: string;
}): FeesSnapshot {
  const total = toCents(totals.total);
  const paid = toCents(totals.paid);
  return {
    total: totals.total,
    collected: totals.paid,
    pending: totals.pending,
    collectedPercent: total === 0n ? null : Number((paid * 2000n + total) / (2n * total)) / 10,
  };
}
