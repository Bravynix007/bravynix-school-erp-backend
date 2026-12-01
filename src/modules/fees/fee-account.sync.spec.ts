import type { AuditService } from '../../platform/audit/index.js';
import type { Tx } from '../../platform/database/index.js';
import { FeeAccountSync, type BillingStructure } from './fee-account.sync.js';
import type { FeeAccountRepository, FeeAccountRow } from './fee-account.repository.js';
import type { CategoryRow, FeeStructureRow, PlanRow } from './fee-structure.repository.js';

const tx = {} as Tx;

const structure = (id: string, ...amounts: [string, string, string][]): BillingStructure => ({
  row: {
    id,
    society_id: 'soc',
    institution_id: 'inst',
    academic_year_id: 'year',
  } as FeeStructureRow,
  categories: amounts.map(
    ([name, amount, discount]) =>
      ({
        id: `${id}-${name}`,
        category_name: name,
        amount,
        discount_amount: discount,
      }) as CategoryRow,
  ),
  plan: [
    { instalment_no: 1, due_date: '2026-06-15' },
    { instalment_no: 2, due_date: '2026-09-15' },
  ] as PlanRow[],
});

const accountOf = (fields: Partial<FeeAccountRow>): FeeAccountRow =>
  ({
    id: 'acc-1',
    society_id: 'soc',
    institution_id: 'inst',
    student_enrolment_id: 'enr-1',
    fee_structure_id: 'old',
    base_amount: '1000.00',
    category_discount_amount: '0.00',
    additional_concession_amount: '0.00',
    concession_note: null,
    total_payable_amount: '1000.00',
    paid_amount: '0.00',
    account_status: 1,
    ...fields,
  }) as FeeAccountRow;

function setup(accounts: FeeAccountRow[] = [], lines: object[] = [], instalments: object[] = []) {
  const calls: Record<string, unknown[]> = {};
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      (calls[name] ??= []).push(args.slice(1));
      return Promise.resolve();
    };
  const repository = {
    ofEnrolments: () => Promise.resolve(accounts),
    lines: () => Promise.resolve(lines),
    instalments: () => Promise.resolve(instalments),
    insertAccounts: record('insertAccounts'),
    update: record('update'),
    deleteLinesExcept: record('deleteLinesExcept'),
    upsertLines: record('upsertLines'),
    deleteInstalmentsBeyond: record('deleteInstalmentsBeyond'),
    upsertInstalments: record('upsertInstalments'),
  } as unknown as FeeAccountRepository;
  const audited: { entityId: string; before: object; after: object }[] = [];
  const audit = {
    record: (_tx: Tx, entry: { entityId: string; before: object; after: object }) => {
      audited.push(entry);
      return Promise.resolve('audit-1');
    },
  } as unknown as AuditService;
  return { sync: new FeeAccountSync(repository, audit), calls, audited };
}

const oldLine = (category: string, discount: string) => ({
  fee_account_id: 'acc-1',
  fee_structure_category_id: `old-${category}`,
  category_name: category,
  student_discount_amount: discount,
});

const oldInstalment = (no: number, due: string, overridden: boolean) => ({
  fee_account_id: 'acc-1',
  instalment_no: no,
  amount_due: due,
  is_amount_overridden: overridden,
});

describe('FeeAccountSync', () => {
  it('writes nothing for no enrolments', async () => {
    const { sync, calls } = setup();
    expect(await sync.bill(tx, structure('new', ['Tuition', '1000.00', '0.00']), [])).toBe(0);
    expect(calls).toEqual({});
  });

  it('opens an account for an enrolment that has none, with its lines and an equal split, and audits nothing', async () => {
    const { sync, calls, audited } = setup();
    const count = await sync.bill(tx, structure('new', ['Tuition', '1000.01', '0.00']), ['enr-9']);
    expect(count).toBe(1);
    const [[created]] = calls.insertAccounts as [
      [{ student_enrolment_id: string; total_payable_amount: string }[]],
    ];
    expect(created).toMatchObject([
      {
        student_enrolment_id: 'enr-9',
        total_payable_amount: '1000.01',
        additional_concession_amount: '0.00',
      },
    ]);
    const [[instalments]] = calls.upsertInstalments as [[{ amount_due: string }[]]];
    expect(instalments.map((entry) => entry.amount_due)).toEqual(['500.00', '500.01']);
    expect(calls.update).toBeUndefined();
    expect(audited).toEqual([]);
  });

  it('moves an account to the new structure, keeps the student’s discount by name, and audits before and after', async () => {
    const { sync, calls, audited } = setup(
      [accountOf({ additional_concession_amount: '100.00', concession_note: 'Sibling' })],
      [oldLine('tuition', '50.00')],
      [oldInstalment(1, '900.00', true), oldInstalment(2, '100.00', false)],
    );
    await sync.bill(tx, structure('new', ['Tuition', '1000.00', '0.00']), ['enr-1']);
    const [[, changes]] = calls.update as [[string, Record<string, unknown>]];
    expect(changes).toMatchObject({
      fee_structure_id: 'new',
      category_discount_amount: '50.00',
      additional_concession_amount: '100.00',
      concession_note: 'Sibling',
      total_payable_amount: '850.00',
      account_status: 1,
    });
    // The amounts the admin set belonged to the old structure and are dropped: an equal split.
    const [[instalments]] = calls.upsertInstalments as [
      [{ amount_due: string; is_amount_overridden: boolean }[]],
    ];
    expect(instalments.map((entry) => [entry.amount_due, entry.is_amount_overridden])).toEqual([
      ['425.00', false],
      ['425.00', false],
    ]);
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      entityId: 'acc-1',
      before: { fee_structure_id: 'old', total_payable_amount: '1000.00' },
      after: { fee_structure_id: 'new', total_payable_amount: '850.00' },
    });
  });

  it('keeps the amounts an admin set while the structure is the same, and writes no entry for an account that did not change', async () => {
    const { sync, calls, audited } = setup(
      [accountOf({ fee_structure_id: 'same', total_payable_amount: '1000.00' })],
      [oldLine('Tuition', '0.00')],
      [oldInstalment(1, '900.00', true), oldInstalment(2, '100.00', false)],
    );
    await sync.bill(tx, structure('same', ['Tuition', '1000.00', '0.00']), ['enr-1']);
    const [[instalments]] = calls.upsertInstalments as [
      [{ amount_due: string; is_amount_overridden: boolean }[]],
    ];
    expect(instalments.map((entry) => [entry.amount_due, entry.is_amount_overridden])).toEqual([
      ['900.00', true],
      ['100.00', false],
    ]);
    expect(audited).toEqual([]);
  });

  it('trims the concession to what is left, and drops its note when nothing is left', async () => {
    const { sync, calls } = setup(
      [accountOf({ additional_concession_amount: '500.00', concession_note: 'Sibling' })],
      [],
      [],
    );
    await sync.bill(tx, structure('new', ['Scholarship', '800.00', '800.00']), ['enr-1']);
    const [[, changes]] = calls.update as [[string, Record<string, unknown>]];
    expect(changes).toMatchObject({
      additional_concession_amount: '0.00',
      concession_note: null,
      total_payable_amount: '0.00',
    });
  });

  it('opens a closed account again, and audits it', async () => {
    const { sync, audited } = setup(
      [accountOf({ fee_structure_id: 'same', account_status: 0 })],
      [oldLine('Tuition', '0.00')],
      [],
    );
    await sync.bill(tx, structure('same', ['Tuition', '1000.00', '0.00']), ['enr-1']);
    expect(audited[0]).toMatchObject({
      before: { account_status: 0 },
      after: { account_status: 1 },
    });
  });

  it('refuses with WOULD_OVERPAY naming the enrolments, and writes nothing', async () => {
    const { sync, calls, audited } = setup([accountOf({ paid_amount: '600.00' })], [], []);
    await expect(
      sync.bill(tx, structure('new', ['Tuition', '500.00', '0.00']), ['enr-1', 'enr-2']),
    ).rejects.toMatchObject({
      code: 'WOULD_OVERPAY',
      options: { details: { studentEnrolmentIds: ['enr-1'] } },
    });
    expect(calls).toEqual({});
    expect(audited).toEqual([]);
  });

  it('audits an account whose lines change though its structure and total payable stay the same', async () => {
    const { sync, audited } = setup(
      [accountOf({ fee_structure_id: 'same' })],
      [oldLine('Tuition', '0.00')],
      [],
    );
    // The category costs 100.00 more and gives 100.00 more discount: the total is still 1000.00.
    await sync.bill(tx, structure('same', ['Tuition', '1100.00', '100.00']), ['enr-1']);
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      before: { base_amount: '1000.00', category_discount_amount: '0.00' },
      after: { base_amount: '1100.00', category_discount_amount: '100.00' },
    });
  });

  it('closes the accounts that are open, audited, and leaves the closed ones as they are', async () => {
    const { sync, calls, audited } = setup();
    const closed = await sync.close(tx, [
      accountOf({ id: 'acc-1' }),
      accountOf({ id: 'acc-2', account_status: 0 }),
    ]);
    expect(closed).toBe(1);
    expect(calls.update).toHaveLength(1);
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      entityId: 'acc-1',
      before: { account_status: 1 },
      after: { account_status: 0 },
    });
  });
});
