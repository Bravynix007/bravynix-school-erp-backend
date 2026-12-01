import { body, problems } from '../../../test/support/dto-validation.js';
import { CreateFeeStructureDto, GetFeeStructureQueryDto } from './fee-structure.dto.js';

const uuid = '0192f3b0-0000-7000-8000-000000000001';
const valid = {
  institutionId: uuid,
  academicYearId: uuid,
  classId: uuid,
  applyTo: 1,
  categories: [{ categoryName: 'Tuition', amount: '30000.00', discountAmount: '2000.00' }],
  instalments: [{ instalmentNo: 1, dueDate: '2026-06-15' }],
};

describe('CreateFeeStructureDto', () => {
  it('takes a class structure, a section structure, and a category without a discount or an order', async () => {
    expect(await problems(body(CreateFeeStructureDto, valid))).toEqual([]);
    expect(
      await problems(body(CreateFeeStructureDto, { ...valid, applyTo: 2, sectionId: uuid })),
    ).toEqual([]);
    expect(
      await problems(
        body(CreateFeeStructureDto, {
          ...valid,
          categories: [{ categoryName: 'Books', amount: '10.00', displayOrder: 3 }],
        }),
      ),
    ).toEqual([]);
  });

  it.each([
    [{ ...valid, institutionId: undefined }, 'institutionId', 'REQUIRED'],
    [{ ...valid, academicYearId: undefined }, 'academicYearId', 'REQUIRED'],
    [{ ...valid, classId: undefined }, 'classId', 'REQUIRED'],
    [{ ...valid, applyTo: undefined }, 'applyTo', 'REQUIRED'],
    [{ ...valid, applyTo: 3 }, 'applyTo', 'INVALID_CODE'],
    [{ ...valid, applyTo: '1' }, 'applyTo', 'INVALID_TYPE'],
    [{ ...valid, sectionId: 'nope' }, 'sectionId', 'INVALID_FORMAT'],
    [{ ...valid, categories: undefined }, 'categories', 'REQUIRED'],
    [{ ...valid, categories: [] }, 'categories', 'TOO_FEW'],
    [
      {
        ...valid,
        categories: Array.from({ length: 21 }, (_, n) => ({
          categoryName: `C${String(n)}`,
          amount: '1.00',
        })),
      },
      'categories',
      'TOO_MANY',
    ],
    [{ ...valid, instalments: [] }, 'instalments', 'TOO_FEW'],
    [
      {
        ...valid,
        instalments: Array.from({ length: 13 }, (_, n) => ({
          instalmentNo: n + 1,
          dueDate: '2026-06-15',
        })),
      },
      'instalments',
      'TOO_MANY',
    ],
    [
      { ...valid, categories: [{ categoryName: '  ', amount: '1.00' }] },
      'categories[0].categoryName',
      'INVALID_FORMAT',
    ],
    [
      { ...valid, categories: [{ categoryName: 'x'.repeat(61), amount: '1.00' }] },
      'categories[0].categoryName',
      'TOO_LONG',
    ],
    [
      { ...valid, categories: [{ categoryName: 'Tuition', amount: 100 }] },
      'categories[0].amount',
      'INVALID_TYPE',
    ],
    [
      { ...valid, categories: [{ categoryName: 'Tuition', amount: '100' }] },
      'categories[0].amount',
      'INVALID_FORMAT',
    ],
    [
      { ...valid, categories: [{ categoryName: 'Tuition', amount: '100.5' }] },
      'categories[0].amount',
      'INVALID_FORMAT',
    ],
    [
      { ...valid, categories: [{ categoryName: 'Tuition', amount: '-1.00' }] },
      'categories[0].amount',
      'INVALID_FORMAT',
    ],
    [
      { ...valid, categories: [{ categoryName: 'Tuition', amount: '10000000000.00' }] },
      'categories[0].amount',
      'INVALID_FORMAT',
    ],
    [
      { ...valid, categories: [{ categoryName: 'Tuition', amount: '1.00', discountAmount: '1' }] },
      'categories[0].discountAmount',
      'INVALID_FORMAT',
    ],
    [
      { ...valid, categories: [{ categoryName: 'Tuition', amount: '1.00', displayOrder: '1' }] },
      'categories[0].displayOrder',
      'INVALID_TYPE',
    ],
    [
      { ...valid, instalments: [{ instalmentNo: 0, dueDate: '2026-06-15' }] },
      'instalments[0].instalmentNo',
      'OUT_OF_RANGE',
    ],
    [
      { ...valid, instalments: [{ instalmentNo: 1, dueDate: '15/06/2026' }] },
      'instalments[0].dueDate',
      'INVALID_FORMAT',
    ],
    [{ ...valid, status: 0 }, 'status', 'FIELD_NOT_ALLOWED'],
  ])('refuses %j', async (value, field, code) => {
    expect(await problems(body(CreateFeeStructureDto, value))).toContainEqual({ field, code });
  });
});

describe('GetFeeStructureQueryDto', () => {
  it('takes an Institution and a class, with a year and a section', async () => {
    expect(
      await problems(body(GetFeeStructureQueryDto, { institutionId: uuid, classId: uuid })),
    ).toEqual([]);
    expect(
      await problems(
        body(GetFeeStructureQueryDto, {
          institutionId: uuid,
          classId: uuid,
          academicYearId: uuid,
          sectionId: uuid,
        }),
      ),
    ).toEqual([]);
  });

  it.each([
    [{ classId: uuid }, 'institutionId', 'REQUIRED'],
    [{ institutionId: uuid }, 'classId', 'REQUIRED'],
    [{ institutionId: uuid, classId: uuid, sectionId: 'nope' }, 'sectionId', 'INVALID_FORMAT'],
    [{ institutionId: uuid, classId: uuid, studentId: uuid }, 'studentId', 'FIELD_NOT_ALLOWED'],
  ])('refuses %j', async (value, field, code) => {
    expect(await problems(body(GetFeeStructureQueryDto, value))).toContainEqual({ field, code });
  });
});
