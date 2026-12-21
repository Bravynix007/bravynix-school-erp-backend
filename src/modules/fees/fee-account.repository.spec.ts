import { sqlRecorder } from '../../../test/support/sql-recorder.js';
import { FeeAccountRepository, type NewAccountInstalment } from './fee-account.repository.js';

const repository = new FeeAccountRepository();

describe('FeeAccountRepository', () => {
  it('locks the accounts of enrolments in ID order, and reads nothing for none', async () => {
    const { tx, queries } = sqlRecorder();
    expect(await repository.ofEnrolments(tx, [])).toEqual([]);
    expect(queries).toEqual([]);
    await repository.ofEnrolments(tx, ['e1', 'e2']);
    expect(queries[0]!.sql).toMatch(
      /"student_enrolment_id" in \(\$1, \$2\) order by "id" for update$/,
    );
  });

  it('locks the accounts of a structure in ID order, the open ones only when asked', async () => {
    const all = sqlRecorder();
    await repository.ofStructure(all.tx, 'structure-1');
    expect(all.queries[0]!.sql).not.toContain('account_status');
    expect(all.queries[0]!.sql).toMatch(/order by "id" for update$/);
    const open = sqlRecorder();
    await repository.ofStructure(open.tx, 'structure-1', true);
    expect(open.queries[0]!.sql).toContain('"account_status" = $2');
    expect(open.queries[0]!.parameters).toEqual(['structure-1', 1]);
  });

  it('inserts accounts in chunks that stay below the driver limit, and none for none', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.insertAccounts(tx, []);
    expect(queries).toEqual([]);
    const rows = Array.from({ length: 501 }, (_, index) => ({ id: `a${index}` }));
    await repository.insertAccounts(tx, rows as never);
    expect(queries).toHaveLength(2);
    expect(queries[0]!.sql).toContain('insert into "student_fee_accounts"');
  });

  it('updates one account and answers the row', async () => {
    const { tx, queries } = sqlRecorder([[{ id: 'a1' }]]);
    expect(await repository.update(tx, 'a1', { account_status: 0 })).toEqual({ id: 'a1' });
    expect(queries[0]!.sql).toMatch(
      /^update "student_fee_accounts" set "account_status" = \$1 where "id" = \$2 returning \*/,
    );
  });

  it('reads the lines with their category names and the instalments in order, and nothing for no accounts', async () => {
    const { tx, queries } = sqlRecorder();
    expect(await repository.lines(tx, [])).toEqual([]);
    expect(await repository.instalments(tx, [])).toEqual([]);
    expect(queries).toEqual([]);
    await repository.lines(tx, ['a1']);
    await repository.instalments(tx, ['a1']);
    expect(queries[0]!.sql).toContain('"c"."category_name"');
    expect(queries[1]!.sql).toMatch(/order by "fee_account_id", "instalment_no"$/);
  });

  it('takes off the lines of other categories and the instalments beyond the plan, for no accounts nothing', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.deleteLinesExcept(tx, [], ['c1']);
    await repository.deleteInstalmentsBeyond(tx, [], 3);
    expect(queries).toEqual([]);
    await repository.deleteLinesExcept(tx, ['a1'], ['c1']);
    await repository.deleteInstalmentsBeyond(tx, ['a1'], 3);
    expect(queries[0]!.sql).toContain('"fee_structure_category_id" not in ($2)');
    expect(queries[1]!.sql).toContain('"instalment_no" > $2');
    expect(queries[1]!.parameters).toEqual(['a1', 3]);
  });

  it('writes lines and instalments as sets that replace what is there, and none for none', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.upsertLines(tx, []);
    await repository.upsertInstalments(tx, []);
    expect(queries).toEqual([]);
    await repository.upsertLines(tx, [{ fee_account_id: 'a1' }] as never);
    await repository.upsertInstalments(tx, [{ fee_account_id: 'a1' } as NewAccountInstalment]);
    expect(queries[0]!.sql).toContain(
      'on conflict ("fee_account_id", "fee_structure_category_id") do update',
    );
    expect(queries[1]!.sql).toContain('on conflict ("fee_account_id", "instalment_no") do update');
    expect(queries[1]!.sql).toContain('"is_amount_overridden" = "excluded"."is_amount_overridden"');
  });

  it('counts the accounts of a structure that hold an active receipt', async () => {
    const { tx, queries } = sqlRecorder([[{ count: 2 }]]);
    expect(await repository.paidCount(tx, 'structure-1')).toBe(2);
    expect(queries[0]!.sql).toContain('exists');
    expect(queries[0]!.parameters).toEqual(['structure-1', 1]);
  });

  it('reads the open account of an enrolment without a lock', async () => {
    const { tx, queries } = sqlRecorder([[{ id: 'a1' }]]);
    expect(await repository.openOf(tx, 'enr-1')).toEqual({ id: 'a1' });
    expect(queries[0]!.sql).toContain('"account_status" = $2');
    expect(queries[0]!.sql).not.toContain('for update');
    expect(queries[0]!.parameters).toEqual(['enr-1', 1]);
  });

  it('reads an account’s lines in the order of the categories, and its receipts newest first', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.breakdown(tx, 'a1');
    await repository.receipts(tx, 'a1');
    expect(queries[0]!.sql).toMatch(/order by "c"\."display_order", "c"\."id"$/);
    expect(queries[1]!.sql).toMatch(/order by "paid_date" desc, "receipt_seq" desc$/);
  });

  it('reads the open accounts of enrolments, and nothing for none', async () => {
    const { tx, queries } = sqlRecorder();
    expect(await repository.openOfEnrolments(tx, [])).toEqual([]);
    expect(queries).toEqual([]);
    await repository.openOfEnrolments(tx, ['e1', 'e2']);
    expect(queries[0]!.sql).toContain(
      '"student_enrolment_id" in ($1, $2) and "account_status" = $3',
    );
  });

  it('adds up the open accounts into two-decimal sums, counts those with a balance, and zeros for no enrolments', async () => {
    const { tx, queries } = sqlRecorder([
      [{ total: '10.00', paid: '4.00', pending: '6.00', owing: '2' }],
    ]);
    expect(await repository.totals(tx, [])).toEqual({
      total: '0.00',
      paid: '0.00',
      pending: '0.00',
      owing: 0,
    });
    expect(queries).toEqual([]);
    expect(await repository.totals(tx, ['e1'])).toEqual({
      total: '10.00',
      paid: '4.00',
      pending: '6.00',
      owing: 2,
    });
    expect(queries[0]!.sql).toContain('numeric(20,2)');
    expect(queries[0]!.sql).toContain('count(*) filter (where balance_amount > 0)');
    expect(queries[0]!.sql).toContain('"account_status" = $2');
  });

  it('finds the enrolments whose open account has a payment status, and none for none', async () => {
    const { tx, queries } = sqlRecorder([[{ student_enrolment_id: 'e2' }]]);
    expect(await repository.enrolmentsWithStatus(tx, [], 1)).toEqual([]);
    expect(queries).toEqual([]);
    expect(await repository.enrolmentsWithStatus(tx, ['e1', 'e2'], 2)).toEqual(['e2']);
    expect(queries[0]!.sql).toContain(
      '"student_enrolment_id" in ($1, $2) and "account_status" = $3 and "payment_status" = $4',
    );
    expect(queries[0]!.parameters).toEqual(['e1', 'e2', 1, 2]);
  });

  it('reads one account, held for the change only when asked', async () => {
    const read = sqlRecorder([[{ id: 'a1' }]]);
    expect(await repository.find(read.tx, 'a1')).toEqual({ id: 'a1' });
    expect(read.queries[0]!.sql).not.toContain('for update');
    const held = sqlRecorder();
    await repository.find(held.tx, 'a1', true);
    expect(held.queries[0]!.sql).toMatch(/where "id" = \$1 for update$/);
  });

  it('sets the student’s own discount on one category of one account', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.setLineDiscount(tx, 'a1', 'c1', {
      student_discount_amount: '500.00',
      updated_by: 'p1',
    });
    expect(queries[0]!.sql).toContain(
      'update "student_fee_account_lines" set "student_discount_amount" = $1',
    );
    expect(queries[0]!.sql).toContain('"fee_account_id" = $3 and "fee_structure_category_id" = $4');
  });
});
