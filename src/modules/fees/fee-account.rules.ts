import { addDays } from '../../common/time/calendar-days.js';

/**
 * The arithmetic of one student's fees (PRD 8.5), in whole paise so nothing is lost to floating point. Pure: the
 * writers apply what these work out.
 */

/** A category of a structure, as billed. */
export interface CategoryFigures {
  id: string;
  amount: bigint;
  discount: bigint;
}

/** One line of an account: what the category costs and what is taken off it. */
export interface LineFigures {
  categoryId: string;
  base: bigint;
  structureDiscount: bigint;
  studentDiscount: bigint;
}

/** What an account owes, from its lines and the extra concession. */
export interface AccountFigures {
  base: bigint;
  categoryDiscount: bigint;
  concession: bigint;
  total: bigint;
}

/** One instalment of an account as it is to be stored. */
export interface PlannedInstalment {
  instalmentNo: number;
  dueDate: string;
  amountDue: bigint;
  amountPaid: bigint;
  overridden: boolean;
}

/** The instalment amounts an account holds now: what an edit may keep. */
export interface HeldInstalment {
  instalmentNo: number;
  amountDue: bigint;
  overridden: boolean;
}

/**
 * The lines of an account for the categories of a structure. A student's own discount on a category (`carried`, by
 * category) stays, up to what the category still costs after its own discount.
 */
export function linesFor(
  categories: readonly CategoryFigures[],
  carried: ReadonlyMap<string, bigint> = new Map(),
): LineFigures[] {
  return categories.map(({ id, amount, discount }) => {
    const wanted = carried.get(id) ?? 0n;
    const room = amount - discount;
    return {
      categoryId: id,
      base: amount,
      structureDiscount: discount,
      studentDiscount: wanted < room ? wanted : room,
    };
  });
}

/**
 * The totals of an account. The extra concession cannot take more than the lines leave to pay ("Discount cannot exceed
 * total fee"), so a smaller structure trims it instead of leaving the account impossible.
 */
export function figuresOf(lines: readonly LineFigures[], wantedConcession: bigint): AccountFigures {
  const base = lines.reduce((sum, line) => sum + line.base, 0n);
  const categoryDiscount = lines.reduce(
    (sum, line) => sum + line.structureDiscount + line.studentDiscount,
    0n,
  );
  const room = base - categoryDiscount;
  const concession = wantedConcession < room ? wantedConcession : room;
  return { base, categoryDiscount, concession, total: room - concession };
}

/**
 * `total` shared by `count` instalments: equal, with the paise left over in the last one (PRD 8.5), so the parts always
 * add up.
 */
export function splitEqually(total: bigint, count: number): bigint[] {
  const each = total / BigInt(count);
  const parts = Array.from({ length: count }, () => each);
  parts[count - 1] = total - each * BigInt(count - 1);
  return parts;
}

/**
 * The instalments of an account. Amounts split equally, unless the count is unchanged and an admin set some of them: those
 * stay, and the rest share what is left (equally, the last taking the odd paise). When what is left cannot be shared (the
 * total fell below what was set) the admin's amounts go and all are split equally again. What the student has paid,
 * `paid`, fills the oldest first (DDD 13.1).
 */
export function planInstalments(
  total: bigint,
  paid: bigint,
  plan: readonly { instalmentNo: number; dueDate: string }[],
  held: readonly HeldInstalment[] | undefined,
): PlannedInstalment[] {
  const keeps = held !== undefined && held.length === plan.length;
  const set = new Map(
    keeps
      ? held.filter((entry) => entry.overridden).map((entry) => [entry.instalmentNo, entry])
      : [],
  );
  const kept = [...set.values()].reduce((sum, entry) => sum + entry.amountDue, 0n);
  const open = plan.filter(({ instalmentNo }) => !set.has(instalmentNo));
  const left = total - kept;
  const usable = set.size > 0 && left >= 0n && (open.length > 0 || left === 0n);
  const amounts = new Map<number, { amount: bigint; overridden: boolean }>();
  if (usable) {
    for (const entry of set.values()) {
      amounts.set(entry.instalmentNo, { amount: entry.amountDue, overridden: true });
    }
    const shares = open.length > 0 ? splitEqually(left, open.length) : [];
    open.forEach(({ instalmentNo }, index) => {
      amounts.set(instalmentNo, { amount: shares[index]!, overridden: false });
    });
  } else {
    splitEqually(total, plan.length).forEach((amount, index) => {
      amounts.set(plan[index]!.instalmentNo, { amount, overridden: false });
    });
  }
  let remaining = paid;
  return plan.map(({ instalmentNo, dueDate }) => {
    const { amount, overridden } = amounts.get(instalmentNo)!;
    const amountPaid = remaining < amount ? remaining : amount;
    remaining -= amountPaid;
    return { instalmentNo, dueDate, amountDue: amount, amountPaid, overridden };
  });
}

/** How many days before its due date an instalment reads as due (the reminder window of PRD 8.6). */
export const DUE_SOON_DAYS = 3;

export type InstalmentStatus = 'paid' | 'overdue' | 'partially_paid' | 'due' | 'upcoming';

/**
 * What an instalment is today (DDD principle 7: worked out when read, never stored). Paid first; then overdue (past the
 * due date with a balance); then partially paid; then due (today or within the next 3 days); otherwise upcoming.
 * `dueDate` and `today` are `YYYY-MM-DD`.
 */
export function instalmentStatus(
  dueDate: string,
  amountDue: bigint,
  amountPaid: bigint,
  today: string,
): InstalmentStatus {
  if (amountPaid >= amountDue) return 'paid';
  if (today > dueDate) return 'overdue';
  if (amountPaid > 0n) return 'partially_paid';
  return dueDate <= addDays(today, DUE_SOON_DAYS) ? 'due' : 'upcoming';
}
