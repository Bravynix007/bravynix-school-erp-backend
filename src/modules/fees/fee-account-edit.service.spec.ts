import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import type { Clock } from '../../common/time/clock.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { ScopeService } from '../../platform/tenancy/index.js';
import type { AcademicYearDirectory } from '../academic-setup/index.js';
import { FeeAccountEditService } from './fee-account-edit.service.js';
import type {
  AccountInstalmentRow,
  BreakdownLine,
  FeeAccountRepository,
  FeeAccountRow,
} from './fee-account.repository.js';
import type { FeeStructureRepository, FeeStructureRow } from './fee-structure.repository.js';

const tx = {} as Tx;
const principal = { personId: 'admin-1' } as Principal;
const structure = {
  id: 'fs-1',
  institution_id: 'inst',
  academic_year_id: 'year',
} as FeeStructureRow;

const account = (fields: Partial<FeeAccountRow> = {}) =>
  ({
    id: 'acc-1',
    version: 3,
    society_id: 'soc',
    institution_id: 'inst',
    student_enrolment_id: 'enr-1',
    fee_structure_id: 'fs-1',
    account_status: 1,
    base_amount: '1000.00',
    category_discount_amount: '0.00',
    additional_concession_amount: '0.00',
    concession_note: null,
    total_payable_amount: '1000.00',
    paid_amount: '0.00',
    ...fields,
  }) as FeeAccountRow;
const line = (id: string, base: string, student = '0.00') =>
  ({
    category_id: id,
    category_name: id,
    base_amount: base,
    structure_discount_amount: '0.00',
    student_discount_amount: student,
    net_amount: base,
  }) as BreakdownLine;
const instalment = (no: number, amount: string, paid = '0.00', overridden = false) =>
  ({
    instalment_no: no,
    due_date: `2026-0${no + 5}-15`,
    amount_due: amount,
    amount_paid: paid,
    is_amount_overridden: overridden,
  }) as AccountInstalmentRow;

function build(
  held: {
    account?: FeeAccountRow | undefined;
    seen?: FeeAccountRow | undefined;
    lines?: BreakdownLine[];
    instalments?: AccountInstalmentRow[];
    structureHeld?: boolean;
    yearClosed?: boolean;
  } = {},
) {
  const row =
    held.account === undefined && 'account' in held ? undefined : (held.account ?? account());
  const seen = 'seen' in held ? held.seen : row;
  const order: string[] = [];
  const find = vi.fn<FeeAccountRepository['find']>((_tx, _id, lock) => {
    order.push(lock ? 'account-locked' : 'account-read');
    return Promise.resolve(lock ? row : seen);
  });
  const update = vi.fn<FeeAccountRepository['update']>((_tx, _id, changes) =>
    Promise.resolve({ ...account(), ...changes } as FeeAccountRow),
  );
  const setLineDiscount = vi.fn<FeeAccountRepository['setLineDiscount']>().mockResolvedValue();
  const upsertInstalments = vi.fn<FeeAccountRepository['upsertInstalments']>().mockResolvedValue();
  const accounts = {
    find,
    update,
    setLineDiscount,
    upsertInstalments,
    breakdown: vi
      .fn<FeeAccountRepository['breakdown']>()
      .mockResolvedValue(held.lines ?? [line('c1', '600.00'), line('c2', '400.00')]),
    instalments: vi
      .fn<FeeAccountRepository['instalments']>()
      .mockResolvedValue(held.instalments ?? [instalment(1, '500.00'), instalment(2, '500.00')]),
    receipts: vi.fn<FeeAccountRepository['receipts']>().mockResolvedValue([]),
  };
  const structures = {
    find: vi.fn<FeeStructureRepository['find']>((_tx, id) => Promise.resolve({ ...structure, id })),
    hold: vi.fn<FeeStructureRepository['hold']>(() => {
      order.push('structure-held');
      return Promise.resolve(held.structureHeld === false ? undefined : structure);
    }),
  };
  const audit = { record: vi.fn<AuditService['record']>().mockResolvedValue('audit-1') };
  const years = {
    requireActive: vi.fn<AcademicYearDirectory['requireActive']>(() =>
      held.yearClosed
        ? Promise.reject(AppException.referenceInactive('academicYearId'))
        : Promise.resolve(),
    ),
  };
  const database = {
    transaction: vi.fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>((_tenant, work) =>
      work(tx),
    ),
  };
  const scope = {
    forPrincipal: vi.fn<ScopeService['forPrincipal']>().mockResolvedValue({ tenant: {} } as never),
    requireInstitution: vi
      .fn<ScopeService['requireInstitution']>()
      .mockResolvedValue({ tenant: {} } as never),
  };
  const service = new FeeAccountEditService(
    database as unknown as DatabaseService,
    accounts as unknown as FeeAccountRepository,
    structures as unknown as FeeStructureRepository,
    scope as unknown as ScopeService,
    years as unknown as AcademicYearDirectory,
    audit as unknown as AuditService,
    { todayIst: () => '2026-06-01' } as unknown as Clock,
  );
  return {
    service,
    order,
    accounts,
    audit,
    years,
    scope,
    update,
    setLineDiscount,
    upsertInstalments,
  };
}

const refusal = async (work: Promise<unknown>) => {
  const error = (await work.catch((caught: unknown) => caught)) as AppException;
  expect(error).toBeInstanceOf(AppException);
  return error;
};

const amountsBody = (...amounts: string[]) => ({
  version: 3,
  instalments: amounts.map((amountDue, index) => ({ instalmentNo: index + 1, amountDue })),
});

const fieldsOfRefused = async (sent: object) =>
  (
    await refusal(build().service.setInstalments(principal, 'acc-1', sent as never))
  ).options.errors?.map((entry) => entry.field);

describe('FeeAccountEditService.setConcession', () => {
  it('holds the structure before the account, then writes the total, the instalments and one audit entry', async () => {
    const t = build();
    await t.service.setConcession(principal, 'acc-1', {
      version: 3,
      additionalConcessionAmount: '200.00',
      concessionNote: ' Sibling ',
    });
    expect(t.order).toEqual(['account-read', 'account-read', 'structure-held', 'account-locked']);
    expect(t.update).toHaveBeenCalledWith(
      tx,
      'acc-1',
      expect.objectContaining({
        additional_concession_amount: '200.00',
        concession_note: 'Sibling',
        total_payable_amount: '800.00',
        updated_by: 'admin-1',
      }),
    );
    expect(t.upsertInstalments.mock.calls[0]![1].map((entry) => entry.amount_due)).toEqual([
      '400.00',
      '400.00',
    ]);
    expect(t.audit.record).toHaveBeenCalledExactlyOnceWith(
      tx,
      expect.objectContaining({ action: 'fee_account.concession_set', entityId: 'acc-1' }),
    );
  });

  it('writes nothing for what the account already has', async () => {
    const t = build();
    await t.service.setConcession(principal, 'acc-1', {
      version: 3,
      additionalConcessionAmount: '0.00',
    });
    expect(t.update).not.toHaveBeenCalled();
    expect(t.audit.record).not.toHaveBeenCalled();
  });

  it('refuses more than the lines leave to pay (422 DISCOUNT_EXCEEDS_TOTAL with the most), writing nothing', async () => {
    const t = build();
    const error = await refusal(
      t.service.setConcession(principal, 'acc-1', {
        version: 3,
        additionalConcessionAmount: '1000.01',
      }),
    );
    expect([error.status, error.code, error.options.errors?.[0]?.params]).toEqual([
      422,
      'DISCOUNT_EXCEEDS_TOTAL',
      { max: '1000.00' },
    ]);
    expect(t.update).not.toHaveBeenCalled();
  });

  it('refuses a total below what was paid (422 WOULD_OVERPAY)', async () => {
    const t = build({ account: account({ paid_amount: '900.00' }) });
    const error = await refusal(
      t.service.setConcession(principal, 'acc-1', {
        version: 3,
        additionalConcessionAmount: '200.00',
      }),
    );
    expect([error.status, error.code, error.options.details]).toEqual([
      422,
      'WOULD_OVERPAY',
      { studentEnrolmentIds: ['enr-1'] },
    ]);
  });

  it('refuses a total one paisa below what was paid, and takes a total equal to it', async () => {
    const paid = { account: account({ paid_amount: '900.00' }) };
    const below = await refusal(
      build(paid).service.setConcession(principal, 'acc-1', {
        version: 3,
        additionalConcessionAmount: '100.01',
      }),
    );
    expect([below.status, below.code]).toEqual([422, 'WOULD_OVERPAY']);
    const t = build(paid);
    await t.service.setConcession(principal, 'acc-1', {
      version: 3,
      additionalConcessionAmount: '100.00',
    });
    expect(t.update).toHaveBeenCalledWith(
      tx,
      'acc-1',
      expect.objectContaining({ total_payable_amount: '900.00' }),
    );
  });

  it('refuses a stale version, an account that is gone or closed, a structure that is gone, and a closed year', async () => {
    const body = { version: 3, additionalConcessionAmount: '1.00' };
    const stale = await refusal(
      build().service.setConcession(principal, 'acc-1', { ...body, version: 2 }),
    );
    expect([stale.status, stale.code, stale.options.details]).toEqual([
      409,
      'VERSION_CONFLICT',
      { currentVersion: 3 },
    ]);
    for (const held of [
      { account: undefined },
      { account: account({ account_status: 0 }) },
      { structureHeld: false },
    ]) {
      const error = await refusal(build(held).service.setConcession(principal, 'acc-1', body));
      expect(error.status).toBe(404);
    }
    const closed = await refusal(
      build({ yearClosed: true }).service.setConcession(principal, 'acc-1', body),
    );
    expect([closed.status, closed.code]).toEqual([422, 'REFERENCE_INACTIVE']);
  });

  it('answers a version conflict for an account that moved to another structure after it was read, even for its new version', async () => {
    const t = build({
      seen: account({ fee_structure_id: 'fs-0' }),
      account: account({ version: 4 }),
    });
    const moved = await refusal(
      t.service.setConcession(principal, 'acc-1', {
        version: 4,
        additionalConcessionAmount: '1.00',
      }),
    );
    expect([moved.code, moved.options.details]).toEqual([
      'VERSION_CONFLICT',
      { currentVersion: 4 },
    ]);
    expect(t.update).not.toHaveBeenCalled();
  });

  it('is 404 for an account the caller cannot see', async () => {
    const t = build({ seen: undefined, account: account() });
    const error = await refusal(
      t.service.setConcession(principal, 'acc-1', {
        version: 3,
        additionalConcessionAmount: '1.00',
      }),
    );
    expect(error.status).toBe(404);
  });
});

describe('FeeAccountEditService.revertConcession', () => {
  it('takes the concession and its note off, and audits the revert', async () => {
    const t = build({
      account: account({
        additional_concession_amount: '200.00',
        concession_note: 'Sibling',
        total_payable_amount: '800.00',
      }),
      instalments: [instalment(1, '400.00'), instalment(2, '400.00')],
    });
    await t.service.revertConcession(principal, 'acc-1', 3);
    expect(t.update).toHaveBeenCalledWith(
      tx,
      'acc-1',
      expect.objectContaining({
        additional_concession_amount: '0.00',
        concession_note: null,
        total_payable_amount: '1000.00',
      }),
    );
    expect(t.audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'fee_account.concession_reverted' }),
    );
  });

  it('writes nothing when there is nothing to revert', async () => {
    const t = build();
    await t.service.revertConcession(principal, 'acc-1', 3);
    expect(t.update).not.toHaveBeenCalled();
  });
});

describe('FeeAccountEditService.setCategoryDiscount', () => {
  it('writes the line, the totals and the audit entry', async () => {
    const t = build();
    await t.service.setCategoryDiscount(principal, 'acc-1', 'c2', {
      version: 3,
      discountAmount: '100.00',
    });
    expect(t.setLineDiscount).toHaveBeenCalledExactlyOnceWith(tx, 'acc-1', 'c2', {
      student_discount_amount: '100.00',
      updated_by: 'admin-1',
    });
    expect(t.update).toHaveBeenCalledWith(
      tx,
      'acc-1',
      expect.objectContaining({
        category_discount_amount: '100.00',
        total_payable_amount: '900.00',
      }),
    );
    expect(t.audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'fee_account.category_discount_set' }),
    );
  });

  it('refuses more than the category costs (422 with the most), and a category the account has no line for (404)', async () => {
    const over = await refusal(
      build().service.setCategoryDiscount(principal, 'acc-1', 'c2', {
        version: 3,
        discountAmount: '400.01',
      }),
    );
    expect([over.code, over.options.errors?.[0]]).toEqual([
      'DISCOUNT_EXCEEDS_TOTAL',
      expect.objectContaining({ field: 'discountAmount', params: { max: '400.00' } }),
    ]);
    const unknown = await refusal(
      build().service.setCategoryDiscount(principal, 'acc-1', 'c9', {
        version: 3,
        discountAmount: '1.00',
      }),
    );
    expect(unknown.status).toBe(404);
  });

  it('writes nothing for the discount it already has', async () => {
    const t = build({
      lines: [line('c1', '600.00'), line('c2', '400.00', '100.00')],
      account: account({ category_discount_amount: '100.00', total_payable_amount: '900.00' }),
      instalments: [instalment(1, '450.00'), instalment(2, '450.00')],
    });
    await t.service.setCategoryDiscount(principal, 'acc-1', 'c2', {
      version: 3,
      discountAmount: '100.00',
    });
    expect(t.setLineDiscount).not.toHaveBeenCalled();
    expect(t.update).not.toHaveBeenCalled();
  });
});

describe('FeeAccountEditService.setInstalments', () => {
  it('writes the amounts that changed, marking the ones that differ from the equal split as set', async () => {
    const t = build();
    await t.service.setInstalments(principal, 'acc-1', amountsBody('300.00', '700.00'));
    expect(
      t.upsertInstalments.mock.calls[0]![1].map((entry) => [
        entry.instalment_no,
        entry.amount_due,
        entry.is_amount_overridden,
      ]),
    ).toEqual([
      [1, '300.00', true],
      [2, '700.00', true],
    ]);
    expect(t.audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'fee_account.instalments_set' }),
    );
  });

  it('fills what was paid into the oldest instalment first', async () => {
    const t = build({
      account: account({ paid_amount: '400.00' }),
      instalments: [instalment(1, '500.00', '400.00'), instalment(2, '500.00')],
    });
    await t.service.setInstalments(principal, 'acc-1', amountsBody('300.00', '700.00'));
    expect(t.upsertInstalments.mock.calls[0]![1].map((entry) => entry.amount_paid)).toEqual([
      '300.00',
      '100.00',
    ]);
  });

  it('writes the paid share of an instalment whose amount stayed as it was but whose share moved', async () => {
    const t = build({
      account: account({ total_payable_amount: '150.00', paid_amount: '70.00' }),
      instalments: [
        instalment(1, '50.00', '50.00', true),
        instalment(2, '50.00', '20.00', true),
        instalment(3, '50.00', '0.00', true),
      ],
    });
    await t.service.setInstalments(principal, 'acc-1', amountsBody('60.00', '50.00', '40.00'));
    expect(
      t.upsertInstalments.mock.calls[0]![1].map((entry) => [
        entry.instalment_no,
        entry.amount_due,
        entry.amount_paid,
      ]),
    ).toEqual([
      [1, '60.00', '60.00'],
      [2, '50.00', '10.00'],
      [3, '40.00', '0.00'],
    ]);
  });

  it('refuses amounts that do not add up (422 with the total expected), writing nothing', async () => {
    const t = build();
    const error = await refusal(
      t.service.setInstalments(principal, 'acc-1', amountsBody('300.00', '700.01')),
    );
    expect([error.status, error.code, error.options.errors?.[0]]).toEqual([
      422,
      'INSTALMENTS_DONT_ADD_UP',
      expect.objectContaining({ field: 'instalments', params: { expected: '1000.00' } }),
    ]);
    expect(t.upsertInstalments).not.toHaveBeenCalled();
  });

  it('refuses a missing, repeated or unknown instalment number (400)', async () => {
    expect(
      await fieldsOfRefused({
        version: 3,
        instalments: [{ instalmentNo: 1, amountDue: '1000.00' }],
      }),
    ).toEqual(['instalments']);
    expect(
      await fieldsOfRefused({
        version: 3,
        instalments: [
          { instalmentNo: 1, amountDue: '500.00' },
          { instalmentNo: 1, amountDue: '500.00' },
          { instalmentNo: 7, amountDue: '0.00' },
        ],
      }),
    ).toEqual(['instalments[1].instalmentNo', 'instalments[2].instalmentNo']);
  });

  it('writes nothing for the amounts it already has', async () => {
    const t = build();
    await t.service.setInstalments(principal, 'acc-1', amountsBody('500.00', '500.00'));
    expect(t.upsertInstalments).not.toHaveBeenCalled();
    expect(t.audit.record).not.toHaveBeenCalled();
  });
});
