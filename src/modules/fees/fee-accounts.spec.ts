import type { Tx } from '../../platform/database/index.js';
import type { FeeAccountRepository, FeeAccountRow } from './fee-account.repository.js';
import type { FeeAccountSync } from './fee-account.sync.js';
import { FeeAccounts } from './fee-accounts.js';
import type { FeeStructureRepository, FeeStructureRow } from './fee-structure.repository.js';

const tx = {} as Tx;
const place = {
  institutionId: 'inst-1',
  academicYearId: 'year-1',
  classId: 'class-2',
  sectionId: 'section-1',
};

const structureRow = (id: string) => ({ id }) as FeeStructureRow;
const account = (fields: Partial<FeeAccountRow>) =>
  ({
    id: 'acc-1',
    student_enrolment_id: 'enr-1',
    fee_structure_id: 'old',
    paid_amount: '0.00',
    account_status: 1,
    ...fields,
  }) as FeeAccountRow;

function build(options: {
  classStructure?: FeeStructureRow;
  sectionStructure?: FeeStructureRow;
  existing?: FeeAccountRow[];
}) {
  const order: string[] = [];
  const lockClass = vi.fn<FeeStructureRepository['lockClass']>(
    (_tx, _institution, _year, classId) => {
      order.push(`lock:${classId}`);
      return Promise.resolve();
    },
  );
  const classStructure = vi.fn<FeeStructureRepository['classStructure']>(() => {
    order.push('class-structure');
    return Promise.resolve(options.classStructure);
  });
  const sectionStructure = vi.fn<FeeStructureRepository['sectionStructure']>(() =>
    Promise.resolve(options.sectionStructure),
  );
  const find = vi.fn<FeeStructureRepository['find']>((_tx, id) => {
    order.push(`lock-structure:${id}`);
    return Promise.resolve(structureRow(id));
  });
  const structures = {
    lockClass,
    classStructure,
    sectionStructure,
    find,
    categories: vi.fn<FeeStructureRepository['categories']>().mockResolvedValue([]),
    instalments: vi.fn<FeeStructureRepository['instalments']>().mockResolvedValue([]),
  } as unknown as FeeStructureRepository;
  const ofEnrolments = vi.fn<FeeAccountRepository['ofEnrolments']>(() => {
    order.push('accounts');
    return Promise.resolve(options.existing ?? []);
  });
  const bill = vi.fn<FeeAccountSync['bill']>().mockResolvedValue(0);
  const close = vi.fn<FeeAccountSync['close']>().mockResolvedValue(0);
  const fees = new FeeAccounts(
    structures,
    { ofEnrolments } as unknown as FeeAccountRepository,
    { bill, close } as unknown as FeeAccountSync,
  );
  return { fees, order, bill, close, lockClass };
}

describe('FeeAccounts.place', () => {
  it('bills nobody for no enrolments, and takes no lock', async () => {
    const t = build({ classStructure: structureRow('class') });
    await t.fees.place(tx, place, []);
    expect(t.order).toEqual([]);
    expect(t.bill).not.toHaveBeenCalled();
  });

  it('takes the class lock, then the structures, then the accounts, and bills through the section’s own structure', async () => {
    const t = build({
      classStructure: structureRow('class'),
      sectionStructure: structureRow('section'),
    });
    await t.fees.place(tx, place, ['enr-1']);
    expect(t.order).toEqual([
      'lock:class-2',
      'class-structure',
      'lock-structure:section',
      'accounts',
    ]);
    expect(t.bill.mock.calls[0]![1].row.id).toBe('section');
    expect(t.bill.mock.calls[0]![2]).toEqual(['enr-1']);
  });

  it('bills through the class structure when the section has none', async () => {
    const t = build({ classStructure: structureRow('class') });
    await t.fees.place(tx, place, ['enr-1']);
    expect(t.bill.mock.calls[0]![1].row.id).toBe('class');
  });

  it('skips an enrolment already billed through that structure, and bills the rest', async () => {
    const t = build({
      classStructure: structureRow('class'),
      existing: [account({ fee_structure_id: 'class' })],
    });
    await t.fees.place(tx, place, ['enr-1', 'enr-2']);
    expect(t.bill.mock.calls[0]![2]).toEqual(['enr-2']);
  });

  it('bills an account that is closed, even through the same structure', async () => {
    const t = build({
      classStructure: structureRow('class'),
      existing: [account({ fee_structure_id: 'class', account_status: 0 })],
    });
    await t.fees.place(tx, place, ['enr-1']);
    expect(t.bill.mock.calls[0]![2]).toEqual(['enr-1']);
  });

  it('closes an account that holds no payment when there is no structure', async () => {
    const t = build({ existing: [account({})] });
    await t.fees.place(tx, place, ['enr-1']);
    expect(t.bill).not.toHaveBeenCalled();
    expect(t.close).toHaveBeenCalledExactlyOnceWith(tx, [account({})]);
  });

  it('refuses a student who has paid when there is no structure, and closes nothing', async () => {
    const t = build({ existing: [account({ paid_amount: '0.01' })] });
    await expect(t.fees.place(tx, place, ['enr-1'])).rejects.toMatchObject({
      status: 422,
      code: 'FEE_STRUCTURE_REQUIRED',
    });
    expect(t.close).not.toHaveBeenCalled();
  });

  it('holds both classes in ID order when the class was corrected, and one when it was not', async () => {
    const corrected = build({ classStructure: structureRow('class') });
    await corrected.fees.place(tx, place, ['enr-1'], 'class-1');
    expect(corrected.lockClass.mock.calls.map((call) => call[3])).toEqual(['class-1', 'class-2']);
    const same = build({ classStructure: structureRow('class') });
    await same.fees.place(tx, place, ['enr-1'], 'class-2');
    expect(same.lockClass).toHaveBeenCalledOnce();
  });
});

describe('FeeAccounts.holdClasses', () => {
  it('takes the lock of each class once, in ID order, whatever order they are named in', async () => {
    const t = build({});
    await t.fees.holdClasses(tx, 'inst-1', 'year-1', ['class-9', 'class-2', 'class-9', 'class-5']);
    expect(t.lockClass.mock.calls.map((call) => call.slice(1))).toEqual([
      ['inst-1', 'year-1', 'class-2'],
      ['inst-1', 'year-1', 'class-5'],
      ['inst-1', 'year-1', 'class-9'],
    ]);
  });

  it('takes none for no classes', async () => {
    const t = build({});
    await t.fees.holdClasses(tx, 'inst-1', 'year-1', []);
    expect(t.lockClass).not.toHaveBeenCalled();
  });
});

describe('FeeAccounts.cancel', () => {
  it('holds the class, then closes the account of the enrolment', async () => {
    const t = build({ existing: [account({})] });
    await t.fees.cancel(
      tx,
      { institutionId: 'inst-1', academicYearId: 'year-1', classId: 'class-2' },
      'enr-1',
    );
    expect(t.order).toEqual(['lock:class-2', 'accounts']);
    expect(t.close).toHaveBeenCalledExactlyOnceWith(tx, [account({})]);
  });
});
