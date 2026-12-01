import { AppException } from '../../common/http/app-exception.js';
import {
  requireApplyTo,
  requireCategories,
  requireInstalments,
  translateFeeStructureError,
} from './fee-structure.rules.js';

const year = { startDate: '2026-06-01', endDate: '2027-03-31' };

function refusal(work: () => unknown): AppException {
  try {
    work();
  } catch (error) {
    if (error instanceof AppException) return error;
    throw error;
  }
  throw new Error('Expected a refusal');
}

const plan = (...dates: string[]) =>
  dates.map((dueDate, index) => ({ instalmentNo: index + 1, dueDate }));

const violation = (constraint: string) => ({ code: '23505', constraint });

const fields = (error: AppException) => error.options.errors?.map((e) => [e.field, e.code]);

describe('requireApplyTo', () => {
  it('asks a section of a section structure and none of a class structure', () => {
    expect(() => requireApplyTo(1, undefined)).not.toThrow();
    expect(() => requireApplyTo(2, 'section-1')).not.toThrow();
    expect(fields(refusal(() => requireApplyTo(2, undefined)))).toEqual([
      ['sectionId', 'REQUIRED'],
    ]);
    expect(fields(refusal(() => requireApplyTo(1, 'section-1')))).toEqual([
      ['sectionId', 'FIELD_NOT_ALLOWED'],
    ]);
  });
});

describe('requireCategories', () => {
  it('answers the total of the amounts less their discounts, in paise', () => {
    expect(
      requireCategories([
        { categoryName: 'Tuition', amount: '30000.00', discountAmount: '2000.00' },
        { categoryName: 'Transport', amount: '12000.00' },
      ]),
    ).toBe(4_000_000n);
  });

  it('takes a discount equal to the amount', () => {
    expect(
      requireCategories([{ categoryName: 'Tuition', amount: '100.00', discountAmount: '100.00' }]),
    ).toBe(0n);
  });

  it('refuses an amount of zero and a discount above the amount (400 OUT_OF_RANGE)', () => {
    const error = refusal(() =>
      requireCategories([
        { categoryName: 'Tuition', amount: '0.00' },
        { categoryName: 'Books', amount: '50.00', discountAmount: '50.01' },
      ]),
    );
    expect(fields(error)).toEqual([
      ['categories[0].amount', 'OUT_OF_RANGE'],
      ['categories[1].discountAmount', 'OUT_OF_RANGE'],
    ]);
  });

  it('refuses a name used twice in any letter case (409 DUPLICATE_CATEGORY)', () => {
    const error = refusal(() =>
      requireCategories([
        { categoryName: 'Tuition', amount: '10.00' },
        { categoryName: ' tuition ', amount: '20.00' },
      ]),
    );
    expect(error.code).toBe('DUPLICATE_CATEGORY');
  });

  it('refuses amounts that together are more than the column holds (400 on categories)', () => {
    const big = { amount: '9999999999.99' };
    const error = refusal(() =>
      requireCategories([
        { categoryName: 'One', ...big },
        { categoryName: 'Two', amount: '0.02' },
      ]),
    );
    expect(fields(error)).toEqual([['categories', 'OUT_OF_RANGE']]);
    expect(() => requireCategories([{ categoryName: 'One', ...big }])).not.toThrow();
  });
});

describe('requireInstalments', () => {
  it('takes dates in order inside the year, the first and last day included', () => {
    expect(() =>
      requireInstalments(plan('2026-06-01', '2026-09-15', '2027-03-31'), year),
    ).not.toThrow();
    expect(() => requireInstalments(plan('2026-08-01'), year)).not.toThrow();
  });

  it('refuses numbers that are not 1, 2, 3 in order (400 INVALID_VALUE)', () => {
    const error = refusal(() =>
      requireInstalments(
        [
          { instalmentNo: 1, dueDate: '2026-08-01' },
          { instalmentNo: 3, dueDate: '2026-09-01' },
        ],
        year,
      ),
    );
    expect(fields(error)).toEqual([['instalments[1].instalmentNo', 'INVALID_VALUE']]);
  });

  it('refuses a date outside the year (422 INSTALMENT_DATE_OUTSIDE_YEAR)', () => {
    expect(refusal(() => requireInstalments(plan('2026-05-31'), year)).code).toBe(
      'INSTALMENT_DATE_OUTSIDE_YEAR',
    );
    expect(refusal(() => requireInstalments(plan('2026-08-01', '2027-04-01'), year)).code).toBe(
      'INSTALMENT_DATE_OUTSIDE_YEAR',
    );
  });

  it('refuses a date that is not later than the one before (422 INSTALMENT_DATES_NOT_ASCENDING)', () => {
    expect(refusal(() => requireInstalments(plan('2026-09-01', '2026-09-01'), year)).code).toBe(
      'INSTALMENT_DATES_NOT_ASCENDING',
    );
    expect(refusal(() => requireInstalments(plan('2026-09-01', '2026-08-01'), year)).code).toBe(
      'INSTALMENT_DATES_NOT_ASCENDING',
    );
  });
});

describe('translateFeeStructureError', () => {
  it('answers a second structure for a class or a section with 409 FEE_STRUCTURE_EXISTS', () => {
    for (const constraint of ['uq_fee_structures_class', 'uq_fee_structures_section']) {
      expect((translateFeeStructureError(violation(constraint)) as AppException).code).toBe(
        'FEE_STRUCTURE_EXISTS',
      );
    }
  });

  it('answers a name taken in the structure with 409 DUPLICATE_CATEGORY', () => {
    expect(
      (translateFeeStructureError(violation('uq_fee_structure_categories_name')) as AppException)
        .code,
    ).toBe('DUPLICATE_CATEGORY');
  });

  it('leaves any other error as it is', () => {
    const other = new Error('boom');
    expect(translateFeeStructureError(other)).toBe(other);
    expect(translateFeeStructureError(violation('uq_something_else'))).toEqual(
      violation('uq_something_else'),
    );
  });
});
