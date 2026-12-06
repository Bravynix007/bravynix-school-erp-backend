import { body, problems } from '../../../test/support/dto-validation.js';
import {
  RevertConcessionQueryDto,
  SetCategoryDiscountDto,
  SetConcessionDto,
  SetInstalmentsDto,
} from './fee-account-edit.dto.js';

describe('SetConcessionDto', () => {
  it('takes an amount with or without a note, and `null` for no note', async () => {
    for (const fields of [{}, { concessionNote: 'Sibling' }, { concessionNote: null }]) {
      const sent = { version: 1, additionalConcessionAmount: '5000.00', ...fields };
      expect(await problems(body(SetConcessionDto, sent))).toEqual([]);
    }
  });

  it.each([
    [{}, 'version', 'REQUIRED'],
    [{ version: 1 }, 'additionalConcessionAmount', 'REQUIRED'],
    [{ version: 1, additionalConcessionAmount: 5 }, 'additionalConcessionAmount', 'INVALID_TYPE'],
    [
      { version: 1, additionalConcessionAmount: '5' },
      'additionalConcessionAmount',
      'INVALID_FORMAT',
    ],
    [
      { version: 1, additionalConcessionAmount: '-5.00' },
      'additionalConcessionAmount',
      'INVALID_FORMAT',
    ],
    [
      { version: 1, additionalConcessionAmount: '1.00', concessionNote: ' ' },
      'concessionNote',
      'INVALID_FORMAT',
    ],
    [
      { version: 1, additionalConcessionAmount: '1.00', concessionNote: 'x'.repeat(501) },
      'concessionNote',
      'TOO_LONG',
    ],
    [{ version: '1', additionalConcessionAmount: '1.00' }, 'version', 'INVALID_TYPE'],
  ])('refuses %j (%s %s)', async (sent, field, code) => {
    expect(await problems(body(SetConcessionDto, sent))).toContainEqual({ field, code });
  });
});

const query = (value: unknown) => body(RevertConcessionQueryDto, { version: value });

describe('RevertConcessionQueryDto', () => {
  it('reads the version from the query text, and refuses what is not one', async () => {
    expect((await query('3')).version).toBe(3);
    expect(await problems(query('abc'))).toEqual([{ field: 'version', code: 'INVALID_TYPE' }]);
    expect(await problems(query('0'))).toEqual([{ field: 'version', code: 'OUT_OF_RANGE' }]);
  });
});

describe('SetCategoryDiscountDto', () => {
  it('takes a two-decimal amount and refuses anything else', async () => {
    expect(
      await problems(body(SetCategoryDiscountDto, { version: 2, discountAmount: '0.00' })),
    ).toEqual([]);
    expect(
      await problems(body(SetCategoryDiscountDto, { version: 2, discountAmount: '1.5' })),
    ).toEqual([{ field: 'discountAmount', code: 'INVALID_FORMAT' }]);
    expect(await problems(body(SetCategoryDiscountDto, { version: 2 }))).toEqual([
      { field: 'discountAmount', code: 'REQUIRED' },
    ]);
  });
});

describe('SetInstalmentsDto', () => {
  const one = { instalmentNo: 1, amountDue: '10.00' };

  it('takes a list of numbered amounts', async () => {
    expect(await problems(body(SetInstalmentsDto, { version: 1, instalments: [one] }))).toEqual([]);
  });

  it.each([
    [{ version: 1, instalments: [] }, 'instalments', 'TOO_FEW'],
    [{ version: 1, instalments: Array.from({ length: 13 }, () => one) }, 'instalments', 'TOO_MANY'],
    [
      { version: 1, instalments: [{ ...one, instalmentNo: 0 }] },
      'instalments[0].instalmentNo',
      'OUT_OF_RANGE',
    ],
    [
      { version: 1, instalments: [{ ...one, amountDue: '10' }] },
      'instalments[0].amountDue',
      'INVALID_FORMAT',
    ],
    [{ version: 1, instalments: [{ instalmentNo: 1 }] }, 'instalments[0].amountDue', 'REQUIRED'],
    [{ version: 1 }, 'instalments', 'REQUIRED'],
  ])('refuses %j (%s %s)', async (sent, field, code) => {
    expect(await problems(body(SetInstalmentsDto, sent))).toContainEqual({ field, code });
  });
});
