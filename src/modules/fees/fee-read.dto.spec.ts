import { body, problems } from '../../../test/support/dto-validation.js';
import { FeeAccountQueryDto, FeeSummaryQueryDto } from './fee-read.dto.js';

const uuid = '0192f3b0-0000-7000-8000-000000000001';

describe('FeeSummaryQueryDto', () => {
  it('takes an Institution and a class, and the optional year, section, search and page', async () => {
    expect(
      await problems(body(FeeSummaryQueryDto, { institutionId: uuid, classId: uuid })),
    ).toEqual([]);
    expect(
      await problems(
        body(FeeSummaryQueryDto, {
          institutionId: uuid,
          classId: uuid,
          academicYearId: uuid,
          sectionId: uuid,
          q: 'di',
          paymentStatus: '2',
          page: '2',
          limit: '10',
        }),
      ),
    ).toEqual([]);
  });

  it.each([
    [{ classId: uuid }, 'institutionId', 'REQUIRED'],
    [{ institutionId: uuid }, 'classId', 'REQUIRED'],
    [{ institutionId: uuid, classId: 'nope' }, 'classId', 'INVALID_FORMAT'],
    [{ institutionId: uuid, classId: uuid, sectionId: 'nope' }, 'sectionId', 'INVALID_FORMAT'],
    [
      { institutionId: uuid, classId: uuid, academicYearId: 'nope' },
      'academicYearId',
      'INVALID_FORMAT',
    ],
    [{ institutionId: uuid, classId: uuid, paymentStatus: '0' }, 'paymentStatus', 'INVALID_CODE'],
    [{ institutionId: uuid, classId: uuid, paymentStatus: '4' }, 'paymentStatus', 'INVALID_CODE'],
    [
      { institutionId: uuid, classId: uuid, paymentStatus: 'paid' },
      'paymentStatus',
      'INVALID_TYPE',
    ],
  ])('refuses %j on %s', async (fields, field, code) => {
    expect(await problems(body(FeeSummaryQueryDto, fields))).toContainEqual({ field, code });
  });
});

describe('FeeAccountQueryDto', () => {
  it('takes no year, or a year', async () => {
    expect(await problems(body(FeeAccountQueryDto, {}))).toEqual([]);
    expect(await problems(body(FeeAccountQueryDto, { academicYearId: uuid }))).toEqual([]);
    expect(await problems(body(FeeAccountQueryDto, { academicYearId: 'nope' }))).toContainEqual({
      field: 'academicYearId',
      code: 'INVALID_FORMAT',
    });
  });
});
