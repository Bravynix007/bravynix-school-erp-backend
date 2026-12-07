import type { YearChoice } from '../academic-setup/index.js';
import { toCents } from '../../common/money/money.js';
import { instalmentStatus, type InstalmentStatus } from './fee-account.rules.js';
import type { BreakdownLine, FeeAccountRow, ReceiptRow } from './fee-account.repository.js';
import type { FeeListedStudent } from './fee-people.js';

/** The tiles above the student list of FEE-06 (PRD 8.1): the sums over every student of the filter, not the page. */
export interface FeeSummaryTiles {
  studentCount: number;
  totalFeesAmount: string;
  paidAmount: string;
  pendingAmount: string;
}

/** One student of the FEE-06 list, with their account's figures, or `account: null` when no structure bills them. */
export interface FeeSummaryStudent {
  studentId: string;
  studentEnrolmentId: string;
  firstName: string;
  lastName: string | null;
  admissionNo: string | null;
  rollNumber: string;
  sectionId: string | null;
  sectionName: string | null;
  account: {
    id: string;
    totalPayableAmount: string;
    paidAmount: string;
    balanceAmount: string;
    paymentStatus: number;
  } | null;
}

export interface FeeSummaryResource {
  summary: FeeSummaryTiles;
  students: FeeSummaryStudent[];
}

type ListedAccount = Pick<
  FeeAccountRow,
  'id' | 'total_payable_amount' | 'paid_amount' | 'balance_amount' | 'payment_status'
>;

export function feeSummaryStudent(
  student: FeeListedStudent,
  account: ListedAccount | undefined,
  sectionName: string | null,
): FeeSummaryStudent {
  return {
    studentId: student.studentId,
    studentEnrolmentId: student.studentEnrolmentId,
    firstName: student.firstName,
    lastName: student.lastName,
    admissionNo: student.admissionNo,
    rollNumber: student.rollNumber,
    sectionId: student.sectionId,
    sectionName,
    account: account
      ? {
          id: account.id,
          totalPayableAmount: account.total_payable_amount,
          paidAmount: account.paid_amount,
          balanceAmount: account.balance_amount,
          paymentStatus: account.payment_status,
        }
      : null,
  };
}

/** A student's Fees tab (API design 10.19). `concessionNote` and a receipt's `note` and `cancelReason` are the admin's. */
export interface FeeAccountResource {
  id: string;
  version: number;
  academicYearId: string;
  summary: {
    totalPayableAmount: string;
    paidAmount: string;
    balanceAmount: string;
    paymentStatus: number;
  };
  breakdown: {
    lines: {
      categoryId: string;
      categoryName: string;
      baseAmount: string;
      structureDiscountAmount: string;
      studentDiscountAmount: string;
      netAmount: string;
    }[];
    baseAmount: string;
    categoryDiscountAmount: string;
    additionalConcessionAmount: string;
    concessionNote?: string | null;
  };
  instalments: {
    instalmentNo: number;
    dueDate: string;
    amountDue: string;
    amountPaid: string;
    status: InstalmentStatus;
  }[];
  receipts: {
    id: string;
    receiptNo: string;
    amount: string;
    paidDate: string;
    paymentMode: number;
    referenceNo: string | null;
    receiptStatus: number;
    isPdfReady: boolean;
    note?: string | null;
    cancelReason?: string | null;
  }[];
}

/** FEE-07's answer: the account, and the Institution's years to choose among, newest first (as EXM-23). */
export type FeeAccountTabResource = FeeAccountResource & { years: YearChoice[] };

export type FeeInstalmentRow = {
  instalment_no: number;
  due_date: string;
  amount_due: string;
  amount_paid: string;
};

/** The Fees tab of one account. `forParent` leaves out what a parent never sees (the notes and the cancel reason). */
export function feeAccountResource(
  account: FeeAccountRow,
  lines: readonly BreakdownLine[],
  instalments: readonly FeeInstalmentRow[],
  receipts: readonly ReceiptRow[],
  today: string,
  forParent: boolean,
): FeeAccountResource {
  return {
    id: account.id,
    version: account.version,
    academicYearId: account.academic_year_id,
    summary: {
      totalPayableAmount: account.total_payable_amount,
      paidAmount: account.paid_amount,
      balanceAmount: account.balance_amount,
      paymentStatus: account.payment_status,
    },
    breakdown: {
      lines: lines.map((line) => ({
        categoryId: line.category_id,
        categoryName: line.category_name,
        baseAmount: line.base_amount,
        structureDiscountAmount: line.structure_discount_amount,
        studentDiscountAmount: line.student_discount_amount,
        netAmount: line.net_amount,
      })),
      baseAmount: account.base_amount,
      categoryDiscountAmount: account.category_discount_amount,
      additionalConcessionAmount: account.additional_concession_amount,
      ...(forParent ? {} : { concessionNote: account.concession_note }),
    },
    instalments: instalments.map((entry) => ({
      instalmentNo: entry.instalment_no,
      dueDate: entry.due_date,
      amountDue: entry.amount_due,
      amountPaid: entry.amount_paid,
      status: instalmentStatus(
        entry.due_date,
        toCents(entry.amount_due),
        toCents(entry.amount_paid),
        today,
      ),
    })),
    receipts: receipts.map((receipt) => ({
      id: receipt.id,
      receiptNo: receipt.receipt_no,
      amount: receipt.amount,
      paidDate: receipt.paid_date,
      paymentMode: receipt.payment_mode,
      referenceNo: receipt.reference_no,
      receiptStatus: receipt.receipt_status,
      isPdfReady: receipt.receipt_pdf_file_id !== null,
      ...(forParent ? {} : { note: receipt.note, cancelReason: receipt.cancel_reason }),
    })),
  };
}
