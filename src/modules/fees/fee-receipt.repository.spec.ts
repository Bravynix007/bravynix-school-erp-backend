import { sqlRecorder } from '../../../test/support/sql-recorder.js';
import { FeeReceiptRepository } from './fee-receipt.repository.js';

const repository = new FeeReceiptRepository();

describe('FeeReceiptRepository', () => {
  it('reads one receipt, held for the change only when asked', async () => {
    const read = sqlRecorder([[{ id: 'r1' }]]);
    expect(await repository.find(read.tx, 'r1')).toEqual({ id: 'r1' });
    expect(read.queries[0]!.sql).toMatch(/from "fee_receipts" where "id" = \$1$/);
    const held = sqlRecorder();
    await repository.find(held.tx, 'r1', true);
    expect(held.queries[0]!.sql).toMatch(/where "id" = \$1 for update$/);
  });

  it("reads the label the year's first receipt was numbered under, and nothing while it has none", async () => {
    const found = sqlRecorder([[{ label: '2026-27' }]]);
    expect(await repository.labelOf(found.tx, 'inst-1', 'year-1')).toBe('2026-27');
    expect(found.queries[0]!.sql).toMatch(
      /reverse\(split_part\(reverse\(receipt_no\), '\/', 2\)\)/,
    );
    expect(found.queries[0]!.sql).toMatch(
      /where "institution_id" = \$1 and "academic_year_id" = \$2 order by "receipt_seq" limit \$3$/,
    );
    expect(await repository.labelOf(sqlRecorder().tx, 'inst-1', 'year-1')).toBeUndefined();
  });

  it('adds a receipt and answers the row', async () => {
    const { tx, queries } = sqlRecorder([[{ id: 'r1' }]]);
    expect(await repository.insert(tx, { receipt_no: 'N' } as never)).toEqual({ id: 'r1' });
    expect(queries[0]!.sql).toMatch(/^insert into "fee_receipts" .* returning \*$/);
  });

  it('changes one receipt by its ID and answers the row', async () => {
    const { tx, queries } = sqlRecorder([[{ id: 'r1' }]]);
    expect(await repository.update(tx, 'r1', { receipt_status: 0 })).toEqual({ id: 'r1' });
    expect(queries[0]!.sql).toMatch(
      /^update "fee_receipts" set "receipt_status" = \$1 where "id" = \$2 returning \*$/,
    );
  });
});
