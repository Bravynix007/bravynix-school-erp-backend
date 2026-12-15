import type { BreakdownLine, FeeAccountRow, ReceiptRow } from './fee-account.repository.js';
import type { FeeListedStudent } from './fee-people.js';
import { feeAccountResource, feeSummaryStudent } from './fee-read.resource.js';

const account = {
  id: 'acc-1',
  version: 4,
  academic_year_id: 'year-1',
  total_payable_amount: '35000.00',
  paid_amount: '12000.00',
  balance_amount: '23000.00',
  payment_status: 2,
  base_amount: '42000.00',
  category_discount_amount: '2000.00',
  additional_concession_amount: '5000.00',
  concession_note: 'Sibling',
} as FeeAccountRow;

const lines = [
  {
    category_id: 'cat-1',
    category_name: 'Tuition',
    base_amount: '30000.00',
    structure_discount_amount: '2000.00',
    student_discount_amount: '0.00',
    net_amount: '28000.00',
  },
] as BreakdownLine[];

const instalments = [
  { instalment_no: 1, due_date: '2026-06-15', amount_due: '17500.00', amount_paid: '12000.00' },
  { instalment_no: 2, due_date: '2026-11-15', amount_due: '17500.00', amount_paid: '0.00' },
];

const receipts = [
  {
    id: 'rec-1',
    receipt_no: 'GVS/2026-27/000123',
    amount: '12000.00',
    paid_date: '2026-06-10',
    payment_mode: 3,
    reference_no: 'UPI-8841',
    receipt_status: 0,
    receipt_pdf_file_id: 'file-1',
    note: 'Desk',
    cancel_reason: 'Wrong student',
  },
] as ReceiptRow[];

describe('feeAccountResource', () => {
  it('shows an admin everything, with each instalment’s status on the day', () => {
    const resource = feeAccountResource(account, lines, instalments, receipts, '2026-07-01', false);
    expect(resource).toMatchObject({
      id: 'acc-1',
      version: 4,
      academicYearId: 'year-1',
      summary: {
        totalPayableAmount: '35000.00',
        paidAmount: '12000.00',
        balanceAmount: '23000.00',
        paymentStatus: 2,
      },
      breakdown: {
        lines: [
          {
            categoryId: 'cat-1',
            categoryName: 'Tuition',
            baseAmount: '30000.00',
            structureDiscountAmount: '2000.00',
            studentDiscountAmount: '0.00',
            netAmount: '28000.00',
          },
        ],
        baseAmount: '42000.00',
        categoryDiscountAmount: '2000.00',
        additionalConcessionAmount: '5000.00',
        concessionNote: 'Sibling',
      },
      receipts: [
        {
          id: 'rec-1',
          receiptNo: 'GVS/2026-27/000123',
          referenceNo: 'UPI-8841',
          receiptStatus: 0,
          isPdfReady: true,
          note: 'Desk',
          cancelReason: 'Wrong student',
        },
      ],
    });
    expect(resource.instalments.map((entry) => entry.status)).toEqual(['overdue', 'upcoming']);
  });

  it('leaves out of a parent’s view the concession note, the receipts’ notes and the cancel reason', () => {
    const resource = feeAccountResource(account, lines, instalments, receipts, '2026-07-01', true);
    expect(resource.breakdown).not.toHaveProperty('concessionNote');
    expect(resource.receipts[0]).not.toHaveProperty('note');
    expect(resource.receipts[0]).not.toHaveProperty('cancelReason');
    expect(JSON.stringify(resource)).not.toContain('Sibling');
    expect(resource.receipts[0]).toMatchObject({
      amount: '12000.00',
      paidDate: '2026-06-10',
      referenceNo: 'UPI-8841',
    });
  });

  it('says a receipt whose PDF is not made yet is not ready', () => {
    const waiting = [{ ...receipts[0]!, receipt_pdf_file_id: null }];
    expect(
      feeAccountResource(account, lines, instalments, waiting, '2026-07-01', false).receipts[0]!
        .isPdfReady,
    ).toBe(false);
  });
});

describe('feeSummaryStudent', () => {
  const student = {
    studentId: 's1',
    studentEnrolmentId: 'e1',
    firstName: 'Diya',
    lastName: null,
    photoFileId: 'file-1',
    admissionNo: 'GVS-1',
    rollNumber: '4',
    sectionId: 'sec-1',
  } as FeeListedStudent;

  it('puts the account’s figures on the student, or none for a student no structure bills', () => {
    const shown = feeSummaryStudent(
      student,
      {
        id: 'acc-1',
        total_payable_amount: '100.00',
        paid_amount: '40.00',
        balance_amount: '60.00',
        payment_status: 2,
      },
      '9 A',
    );
    expect(shown).toMatchObject({
      studentId: 's1',
      firstName: 'Diya',
      photoFileId: 'file-1',
      sectionName: '9 A',
      account: {
        id: 'acc-1',
        totalPayableAmount: '100.00',
        paidAmount: '40.00',
        balanceAmount: '60.00',
        paymentStatus: 2,
      },
    });
    expect(feeSummaryStudent(student, undefined, null)).toMatchObject({
      sectionName: null,
      account: null,
    });
  });
});
