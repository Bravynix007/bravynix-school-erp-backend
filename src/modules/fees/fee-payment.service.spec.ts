import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import type { Clock } from '../../common/time/clock.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { JobQueue } from '../../platform/jobs/index.js';
import type { Notifications } from '../../platform/notifications/index.js';
import type { Tx } from '../../platform/database/index.js';
import type { FileDirectory } from '../../platform/files/index.js';
import type { IdempotencyService } from '../../platform/idempotency/index.js';
import type { NumberSequenceService } from '../../platform/numbering/index.js';
import type { InstitutionDirectory } from '../../platform/tenancy/index.js';
import type {
  AcademicYearDirectory,
  ClassDirectory,
  SectionDirectory,
} from '../academic-setup/index.js';
import type { FeeAccountAccess } from './fee-account-access.js';
import type { FeeAccountPaid } from './fee-account-paid.js';
import type {
  AccountInstalmentRow,
  FeeAccountRepository,
  FeeAccountRow,
} from './fee-account.repository.js';
import type { FeePeople } from './fee-people.js';
import type { FeeReceiptHead, ReceiptHead } from './fee-receipt-head.js';
import type { RecordPaymentDto } from './fee-payment.dto.js';
import { FeePaymentService } from './fee-payment.service.js';
import type { FeeReceiptRepository, FeeReceiptRow } from './fee-receipt.repository.js';

const tx = {} as Tx;
const principal = { personId: 'admin-1' } as Principal;

const account = (fields: Partial<FeeAccountRow> = {}) =>
  ({
    id: 'acc-1',
    version: 3,
    society_id: 'soc',
    institution_id: 'inst',
    academic_year_id: 'year',
    student_enrolment_id: 'enr-1',
    account_status: 1,
    total_payable_amount: '1000.00',
    paid_amount: '200.00',
    ...fields,
  }) as FeeAccountRow;

const sent = (fields: Partial<RecordPaymentDto> = {}) =>
  ({ amount: '300.00', paidDate: '2026-05-20', paymentMode: 1, ...fields }) as RecordPaymentDto;

function build(
  options: {
    account?: FeeAccountRow | undefined;
    year?: { open: boolean; startDate: string; endDate: string } | undefined;
    student?: object | undefined;
    institution?: object | undefined;
    fileRefused?: boolean;
    firstLabel?: string;
    guardians?: object[];
    head?: ReceiptHead;
  } = {},
) {
  const order: string[] = [];
  const row = 'account' in options ? options.account : account();
  const find = vi.fn<FeeAccountRepository['find']>((_tx, _id, lock) => {
    order.push(lock ? 'account-locked' : 'account-read');
    return Promise.resolve(row);
  });
  const accounts = {
    find,
    breakdown: vi.fn<FeeAccountRepository['breakdown']>().mockResolvedValue([]),
    instalments: vi.fn<FeeAccountRepository['instalments']>().mockResolvedValue([
      {
        instalment_no: 1,
        due_date: '2026-06-15',
        amount_due: '1000.00',
        amount_paid: '500.00',
      } as AccountInstalmentRow,
    ]),
    receipts: vi.fn<FeeAccountRepository['receipts']>().mockResolvedValue([]),
  };
  const insert = vi.fn<FeeReceiptRepository['insert']>((_tx, values) => {
    order.push('receipt-inserted');
    return Promise.resolve({ id: 'rec-1', ...values } as unknown as FeeReceiptRow);
  });
  const labelOf = vi.fn<FeeReceiptRepository['labelOf']>().mockResolvedValue(options.firstLabel);
  const set = vi.fn<FeeAccountPaid['set']>((_tx, _by, held, paid) => {
    order.push('paid-set');
    return Promise.resolve({
      ...held,
      paid_amount: `${paid / 100n}.${String(paid % 100n).padStart(2, '0')}`,
    } as FeeAccountRow);
  });
  const nextFeeReceipt = vi.fn<NumberSequenceService['nextFeeReceipt']>(() => {
    order.push('number-taken');
    return Promise.resolve({ receiptNo: 'GVS/2026-27/000007', receiptSeq: 7 });
  });
  const requireReady = vi.fn<FileDirectory['requireReady']>(() =>
    options.fileRefused ? Promise.reject(AppException.notFound()) : Promise.resolve(),
  );
  const headOfSchool = vi
    .fn<FeeReceiptHead['of']>()
    .mockResolvedValue(options.head ?? { logoFileId: null, lines: {} });
  const audit = { record: vi.fn<AuditService['record']>().mockResolvedValue('audit-1') };
  const enqueue = vi.fn<JobQueue['enqueue']>((_tx, _request) => {
    order.push('job-queued');
    return Promise.resolve('job-1');
  });
  const run = vi.fn<IdempotencyService['run']>((_call, work) =>
    work(tx).then((done) => done.result as never),
  );
  const institutions = {
    find: vi
      .fn<InstitutionDirectory['find']>()
      .mockResolvedValue(
        ('institution' in options
          ? options.institution
          : { id: 'inst', name: 'Green Valley', code: 'GVS' }) as never,
      ),
  };
  const years = {
    openYear: vi
      .fn<AcademicYearDirectory['openYear']>()
      .mockResolvedValue(
        'year' in options
          ? options.year
          : { open: true, startDate: '2026-04-01', endDate: '2027-03-31' },
      ),
  };
  const people = {
    guardiansOf: vi.fn<FeePeople['guardiansOf']>().mockResolvedValue(
      (options.guardians ?? [
        {
          studentEnrolmentId: 'enr-1',
          studentId: 'stu-1',
          firstName: 'Diya',
          userIds: ['parent-1', 'parent-2'],
        },
      ]) as never,
    ),
    describe: vi.fn<FeePeople['describe']>().mockResolvedValue(
      ('student' in options
        ? options.student
        : {
            firstName: 'Diya',
            lastName: 'Rao',
            admissionNo: 'A-1',
            classId: 'class-9',
            sectionId: 'sec-a',
          }) as never,
    ),
  };
  const notify = vi.fn<Notifications['notify']>(() => {
    order.push('guardians-told');
    return Promise.resolve('notify-1');
  });
  const classes = {
    displayNameOf: vi.fn<ClassDirectory['displayNameOf']>().mockResolvedValue('9th Grade'),
  };
  const sections = {
    names: vi
      .fn<SectionDirectory['names']>()
      .mockResolvedValue(
        new Map([['sec-a', { displayName: 'A', classId: 'class-9', className: '9th' }]]),
      ),
  };
  const service = new FeePaymentService(
    {
      ofAccount: vi
        .fn<FeeAccountAccess['ofAccount']>()
        .mockResolvedValue({ tenant: { societyId: 'soc' } } as never),
    } as unknown as FeeAccountAccess,
    accounts as unknown as FeeAccountRepository,
    { insert, labelOf } as unknown as FeeReceiptRepository,
    { set } as unknown as FeeAccountPaid,
    people as unknown as FeePeople,
    institutions as unknown as InstitutionDirectory,
    years as unknown as AcademicYearDirectory,
    classes as unknown as ClassDirectory,
    sections as unknown as SectionDirectory,
    { requireReady } as unknown as FileDirectory,
    { of: headOfSchool } as unknown as FeeReceiptHead,
    { nextFeeReceipt } as unknown as NumberSequenceService,
    { run } as unknown as IdempotencyService,
    audit as unknown as AuditService,
    { enqueue } as unknown as JobQueue,
    { notify } as unknown as Notifications,
    { todayIst: () => '2026-06-01' } as unknown as Clock,
  );
  return {
    service,
    order,
    insert,
    set,
    nextFeeReceipt,
    labelOf,
    requireReady,
    audit,
    enqueue,
    notify,
    run,
    sections,
    people,
  };
}

const refusal = async (work: Promise<unknown>) => {
  const error = (await work.catch((caught: unknown) => caught)) as AppException;
  expect(error).toBeInstanceOf(AppException);
  return error;
};

describe('FeePaymentService.record', () => {
  it('holds the account, takes the number and writes the receipt, the paid sum and the audit, in that order', async () => {
    const t = build();
    const res = await t.service.record(principal, 'key', 'acc-1', sent({ note: 'Term 1' }));
    expect(t.order).toEqual([
      'account-locked',
      'number-taken',
      'receipt-inserted',
      'paid-set',
      'job-queued',
      'guardians-told',
    ]);
    expect(res.options).toMatchObject({ status: 201, code: 'PAYMENT_RECORDED' });
    expect(t.run.mock.calls[0]![0]).toMatchObject({
      operation: 'fees.record_payment',
      key: 'key',
      tenant: { societyId: 'soc', personId: 'admin-1' },
    });
    expect(t.labelOf).toHaveBeenCalledWith(tx, 'inst', 'year');
    expect(t.nextFeeReceipt).toHaveBeenCalledWith(tx, {
      societyId: 'soc',
      institutionId: 'inst',
      institutionCode: 'GVS',
      yearLabel: '2026-27',
    });
    expect(t.set).toHaveBeenCalledWith(
      tx,
      principal,
      expect.objectContaining({ id: 'acc-1' }),
      50_000n,
    );
    expect(t.audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'fee_receipt.recorded',
        entityId: 'rec-1',
        before: { paid_amount: '200.00' },
      }),
    );
  });

  it('queues the job that draws the PDF in the same transaction, for the receipt just made', async () => {
    const t = build();
    await t.service.record(principal, 'key', 'acc-1', sent());
    expect(t.enqueue).toHaveBeenCalledWith(tx, {
      kind: 'fees.render_receipt',
      societyId: expect.any(String) as string,
      institutionId: 'inst',
      startedBy: 'admin-1',
      payload: { receiptId: 'rec-1', cancelled: false },
    });
  });

  it('tells the guardians of the student a payment was recorded, opening the receipt and naming no amount', async () => {
    const t = build();
    await t.service.record(principal, 'key', 'acc-1', sent());
    expect(t.people.guardiansOf).toHaveBeenCalledWith(tx, ['enr-1']);
    expect(t.notify).toHaveBeenCalledTimes(1);
    const [notifiedTx, notice, startedBy] = t.notify.mock.calls[0]!;
    expect(notifiedTx).toBe(tx);
    expect(startedBy).toBe('admin-1');
    expect(notice).toMatchObject({
      sourceKey: 'fee-receipt:rec-1',
      category: 5,
      title: 'Payment received',
      target: { type: 7, id: 'rec-1' },
      receivers: [
        { userId: 'parent-1', studentId: 'stu-1' },
        { userId: 'parent-2', studentId: 'stu-1' },
      ],
    });
    expect(notice.body).not.toMatch(/\d/);
  });

  it('writes no notice for a student no guardian can sign in for', async () => {
    const t = build({ guardians: [] });
    const res = await t.service.record(principal, 'key', 'acc-1', sent());
    expect(res.options).toMatchObject({ status: 201 });
    expect(t.notify).not.toHaveBeenCalled();
  });

  it('freezes what the receipt shows, without the note', async () => {
    const t = build();
    await t.service.record(principal, 'key', 'acc-1', sent({ note: 'Term 1', referenceNo: 'R-1' }));
    const values = t.insert.mock.calls[0]![1];
    expect(values).toMatchObject({
      receipt_no: 'GVS/2026-27/000007',
      receipt_seq: 7,
      amount: '300.00',
      note: 'Term 1',
      reference_no: 'R-1',
      created_by: 'admin-1',
      logo_file_id: null,
    });
    expect(JSON.parse(values.receipt_snapshot)).toEqual({
      institution: { name: 'Green Valley', code: 'GVS' },
      student: { name: 'Diya Rao', admissionNo: 'A-1', className: '9th Grade', sectionName: 'A' },
      academicYear: '2026-27',
      receiptNo: 'GVS/2026-27/000007',
      amount: '300.00',
      paidDate: '2026-05-20',
      paymentMode: 1,
      referenceNo: 'R-1',
      totalPayableAmount: '1000.00',
      paidAmount: '500.00',
      balanceAmount: '500.00',
    });
  });

  it('freezes the head the school chose: the address and number in the snapshot, the logo on the receipt', async () => {
    const lines = { address: '12 Temple Road, Bengaluru 560041', phone: '+91 90000 00000' };
    const t = build({ head: { logoFileId: 'logo-1', lines } });
    await t.service.record(principal, 'key', 'acc-1', sent());
    const values = t.insert.mock.calls[0]![1];
    expect(values.logo_file_id).toBe('logo-1');
    expect((JSON.parse(values.receipt_snapshot) as { institution: object }).institution).toEqual({
      name: 'Green Valley',
      code: 'GVS',
      ...lines,
    });
  });

  it('names a student who was never placed in a section without one', async () => {
    const t = build({
      student: {
        firstName: 'Diya',
        lastName: null,
        admissionNo: null,
        classId: 'c',
        sectionId: null,
      },
    });
    await t.service.record(principal, 'key', 'acc-1', sent());
    expect(JSON.parse(t.insert.mock.calls[0]![1].receipt_snapshot).student).toEqual({
      name: 'Diya',
      admissionNo: null,
      className: '9th Grade',
      sectionName: null,
    });
    expect(t.sections.names).not.toHaveBeenCalled();
  });

  it('takes the whole balance, and a payment on the day the year started', async () => {
    const t = build();
    await t.service.record(
      principal,
      'key',
      'acc-1',
      sent({ amount: '800.00', paidDate: '2026-04-01' }),
    );
    expect(t.set).toHaveBeenCalledWith(tx, principal, expect.anything(), 100_000n);
  });

  it.each([
    ['an amount of nothing', sent({ amount: '0.00' }), { amount: 'OUT_OF_RANGE' }],
    ['a bank transfer without a reference', sent({ paymentMode: 2 }), { referenceNo: 'REQUIRED' }],
    [
      'both',
      sent({ amount: '0.00', paymentMode: 4 }),
      { amount: 'OUT_OF_RANGE', referenceNo: 'REQUIRED' },
    ],
  ])(
    'refuses %s (400) before it asks for a key, a lock or a number',
    async (_name, body, fields) => {
      const t = build();
      const error = await refusal(t.service.record(principal, 'key', 'acc-1', body));
      expect(error.status).toBe(400);
      expect(
        Object.fromEntries((error.options.errors ?? []).map((e) => [e.field, e.code])),
      ).toEqual(fields);
      expect(t.run).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'a closed account',
      { account: account({ account_status: 0 }) },
      sent(),
      422,
      'ACCOUNT_CLOSED',
    ],
    ['an account that is gone', { account: undefined }, sent(), 404, 'NOT_FOUND'],
    ['a year that is gone', { year: undefined }, sent(), 404, 'NOT_FOUND'],
    ['a day that has not come', {}, sent({ paidDate: '2026-06-02' }), 422, 'DATE_IN_FUTURE'],
    [
      'a day before the year',
      {},
      sent({ paidDate: '2026-03-31' }),
      422,
      'DATE_OUTSIDE_CURRENT_YEAR',
    ],
    ['more than the balance', {}, sent({ amount: '800.01' }), 422, 'AMOUNT_EXCEEDS_BALANCE'],
    [
      'a proof that is not one',
      { fileRefused: true },
      sent({ proofFileId: 'f' }),
      404,
      'NOT_FOUND',
    ],
  ])('refuses %s, and takes no number for it', async (_name, options, body, status, code) => {
    const t = build(options);
    const error = await refusal(t.service.record(principal, 'key', 'acc-1', body));
    expect([error.status, error.code]).toEqual([status, code]);
    expect(t.nextFeeReceipt).not.toHaveBeenCalled();
    expect(t.insert).not.toHaveBeenCalled();
    expect(t.set).not.toHaveBeenCalled();
  });

  it.each([
    ['an Institution that is gone', { institution: undefined }],
    ['a student that is gone', { student: undefined }],
  ])('writes nothing for %s', async (_name, options) => {
    const t = build(options);
    const error = await refusal(t.service.record(principal, 'key', 'acc-1', sent()));
    expect(error.status).toBe(404);
    expect(t.insert).not.toHaveBeenCalled();
    expect(t.set).not.toHaveBeenCalled();
  });

  it('says what the most is when the amount is more than the balance', async () => {
    const error = await refusal(
      build().service.record(principal, 'key', 'acc-1', sent({ amount: '800.01' })),
    );
    expect(error.options.errors).toMatchObject([
      { field: 'amount', code: 'AMOUNT_EXCEEDS_BALANCE', params: { max: '800.00' } },
    ]);
  });

  it('checks a proof as a Ready payment proof of the Institution', async () => {
    const t = build();
    await t.service.record(principal, 'key', 'acc-1', sent({ proofFileId: 'f1' }));
    expect(t.requireReady).toHaveBeenCalledWith(
      tx,
      'f1',
      { purpose: 7, institutionId: 'inst' },
      'proofFileId',
    );
    const none = build();
    await none.service.record(principal, 'key', 'acc-1', sent());
    expect(none.requireReady).not.toHaveBeenCalled();
  });
});
