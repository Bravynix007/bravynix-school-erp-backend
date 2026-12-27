import { sql, type Kysely } from 'kysely';
import { fromCents, toCents } from '../common/money/money.js';
import { figuresOf, linesFor, planInstalments } from '../modules/fees/fee-account.rules.js';
import { classes, clearScope, scopeTo, seededYearId } from './academic-seed.js';
import { seededEnrolmentId, seededStudents } from './people-seed.js';
import { institutions } from './two-worlds.js';

const seedId = (n: number): string => `00000000-0000-7000-8000-${n.toString().padStart(12, '0')}`;

/** What a seeded class is billed: tuition (with a discount for everyone), books and transport, in rupees. */
export const feeCategories: readonly { name: string; amount: string; discount: string }[] = [
  { name: 'Tuition', amount: '30000.00', discount: '2000.00' },
  { name: 'Books', amount: '3000.00', discount: '0.00' },
  { name: 'Transport', amount: '6000.00', discount: '0.00' },
];

/** The three due dates of the seeded year (June 2026 to March 2027). */
export const feeDueDates: readonly string[] = ['2026-06-15', '2026-09-15', '2026-12-15'];

export interface SeedFeeStructure {
  id: string;
  institutionId: string;
  academicYearId: string;
  classId: string;
  /** The ID of the category `n` of `feeCategories`. */
  categoryId: (n: number) => string;
}

/** The net total of the seeded structure, in rupees. */
export const feeStructureTotal = fromCents(
  feeCategories.reduce((sum, c) => sum + toCents(c.amount) - toCents(c.discount), 0n),
);

/**
 * Writes the fees of a whole class: the structure, its categories and its three due dates. Safe to run twice: rows are
 * keyed by their fixed IDs.
 */
export async function insertFeeStructure(
  db: Kysely<unknown>,
  structure: SeedFeeStructure,
): Promise<void> {
  const societyId = await scopeTo(db, structure.institutionId, `fees of ${structure.classId}`);
  await sql`
    insert into fee_structures
      (id, society_id, institution_id, academic_year_id, class_id, total_amount, instalment_count)
    values (${structure.id}, ${societyId}, ${structure.institutionId}, ${structure.academicYearId},
      ${structure.classId}, ${feeStructureTotal}, ${feeDueDates.length})
    on conflict (id) do nothing
  `.execute(db);
  for (const [n, category] of feeCategories.entries()) {
    await sql`
      insert into fee_structure_categories
        (id, society_id, institution_id, fee_structure_id, category_name, amount, discount_amount, display_order)
      values (${structure.categoryId(n)}, ${societyId}, ${structure.institutionId}, ${structure.id}, ${category.name},
        ${category.amount}, ${category.discount}, ${n})
      on conflict (id) do nothing
    `.execute(db);
  }
  for (const [n, dueDate] of feeDueDates.entries()) {
    await sql`
      insert into fee_structure_instalments (fee_structure_id, instalment_no, society_id, institution_id, due_date)
      values (${structure.id}, ${n + 1}, ${societyId}, ${structure.institutionId}, ${dueDate})
      on conflict (fee_structure_id, instalment_no) do nothing
    `.execute(db);
  }
  await clearScope(db);
}

/** Writes one student's account under a seeded structure: lines, totals and an equal split into the due dates. */
async function insertFeeAccount(
  db: Kysely<unknown>,
  account: {
    id: string;
    enrolmentId: string;
    structure: SeedFeeStructure;
    /** A first payment, in rupees, with the receipt it was given. */
    payment?: { amount: string; receiptNo: string };
  },
): Promise<void> {
  const { structure } = account;
  const societyId = await scopeTo(db, structure.institutionId, `fee account ${account.id}`);
  const lines = linesFor(
    feeCategories.map((category, n) => ({
      id: structure.categoryId(n),
      amount: toCents(category.amount),
      discount: toCents(category.discount),
    })),
  );
  const totals = figuresOf(lines, 0n);
  const paid = account.payment ? toCents(account.payment.amount) : 0n;
  await sql`
    insert into student_fee_accounts
      (id, society_id, institution_id, academic_year_id, student_enrolment_id, fee_structure_id, base_amount,
       category_discount_amount, additional_concession_amount, total_payable_amount, paid_amount)
    values (${account.id}, ${societyId}, ${structure.institutionId}, ${structure.academicYearId},
      ${account.enrolmentId}, ${structure.id}, ${fromCents(totals.base)}, ${fromCents(totals.categoryDiscount)}, 0,
      ${fromCents(totals.total)}, ${fromCents(paid)})
    on conflict (id) do nothing
  `.execute(db);
  for (const line of lines) {
    await sql`
      insert into student_fee_account_lines
        (fee_account_id, fee_structure_category_id, society_id, institution_id, base_amount, structure_discount_amount)
      values (${account.id}, ${line.categoryId}, ${societyId}, ${structure.institutionId}, ${fromCents(line.base)},
        ${fromCents(line.structureDiscount)})
      on conflict (fee_account_id, fee_structure_category_id) do nothing
    `.execute(db);
  }
  const plan = planInstalments(
    totals.total,
    paid,
    feeDueDates.map((dueDate, n) => ({ instalmentNo: n + 1, dueDate })),
    undefined,
  );
  for (const entry of plan) {
    await sql`
      insert into student_fee_instalments
        (fee_account_id, instalment_no, society_id, institution_id, due_date, amount_due, amount_paid)
      values (${account.id}, ${entry.instalmentNo}, ${societyId}, ${structure.institutionId}, ${entry.dueDate},
        ${fromCents(entry.amountDue)}, ${fromCents(entry.amountPaid)})
      on conflict (fee_account_id, instalment_no) do nothing
    `.execute(db);
  }
  if (account.payment) {
    // The counter of the Institution's receipts for the year stands after the one number given.
    const prefix = account.payment.receiptNo.slice(
      0,
      account.payment.receiptNo.lastIndexOf('/') + 1,
    );
    await sql`
      insert into fee_receipts
        (id, society_id, institution_id, academic_year_id, fee_account_id, receipt_no, receipt_seq, amount, paid_date,
         payment_mode, receipt_snapshot)
      values (${account.id}, ${societyId}, ${structure.institutionId}, ${structure.academicYearId}, ${account.id},
        ${account.payment.receiptNo}, 1, ${account.payment.amount}, '2026-06-10', 1,
        ${JSON.stringify({ seeded: true, academicYear: '2026-27' })}::jsonb)
      on conflict (id) do nothing
    `.execute(db);
    await sql`
      insert into number_sequences (sequence_type, society_id, institution_id, period_key, prefix, next_value)
      values (1, ${societyId}, ${structure.institutionId}, '2026-27', ${prefix}, 2)
      on conflict on constraint uq_number_sequences_scope do nothing
    `.execute(db);
  }
  await clearScope(db);
}

/** The seeded structure of class `n` of the two-worlds list. */
export const seededFeeStructure = (n: number): SeedFeeStructure => {
  const found = classes[n];
  const institution = institutions.find((entry) => entry.id === found?.institutionId);
  if (!found || !institution) throw new Error(`No seeded class ${String(n)}`);
  return {
    id: seedId(11001 + n),
    institutionId: found.institutionId,
    academicYearId: seededYearId(institution.key),
    classId: found.id,
    categoryId: (k) => seedId(11101 + n * 10 + k),
  };
};

/** The seeded account of the student of child `index` in the two-worlds list. */
export const seededFeeAccountId = (index: number): string => seedId(11501 + index);

/**
 * Every two-worlds class bills the same fees for the year, and every seeded student has an account under their class's
 * structure, so a test can show one Society's fees are hidden from another. Safe to run twice.
 */
export async function writeFeesSeed(db: Kysely<unknown>): Promise<void> {
  if (db.isTransaction) return writeIn(db);
  await db.transaction().execute(writeIn);
}

/** Writes the choice of one Institution for the head of its receipts: nothing chosen, so seeded receipts stay bare. */
async function insertFeeReceiptSettings(db: Kysely<unknown>, institutionId: string): Promise<void> {
  const societyId = await scopeTo(db, institutionId, `receipt settings of ${institutionId}`);
  await sql`
    insert into fee_receipt_settings (society_id, institution_id, show_logo, show_address, show_phone)
    values (${societyId}, ${institutionId}, false, false, false)
    on conflict (institution_id) do nothing
  `.execute(db);
  await clearScope(db);
}

async function writeIn(tx: Kysely<unknown>): Promise<void> {
  for (const institution of institutions) await insertFeeReceiptSettings(tx, institution.id);
  for (const n of classes.keys()) await insertFeeStructure(tx, seededFeeStructure(n));
  // The first student of each Institution has paid the first part, so every table has rows in every world.
  const paying = new Set(
    institutions.map((i) => seededStudents.find((student) => student.home.id === i.id)?.index),
  );
  for (const student of seededStudents) {
    const n = classes.findIndex((entry) => entry.id === student.classId);
    await insertFeeAccount(tx, {
      id: seededFeeAccountId(student.index),
      enrolmentId: seededEnrolmentId(student.index),
      structure: seededFeeStructure(n),
      ...(paying.has(student.index)
        ? { payment: { amount: '5000.00', receiptNo: `${student.home.code}/2026-27/000001` } }
        : {}),
    });
  }
}
