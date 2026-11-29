import { body, problems } from '../../../test/support/dto-validation.js';
import { StudentResultsQueryDto } from './student-result.dto.js';

const uuid = '0192f3b0-0000-7000-8000-000000000001';

describe('StudentResultsQueryDto', () => {
  it('takes an academic year, or none', async () => {
    expect(await problems(body(StudentResultsQueryDto, { academicYearId: uuid }))).toEqual([]);
    expect(await problems(body(StudentResultsQueryDto, {}))).toEqual([]);
  });

  it('refuses a year that is not an ID', async () => {
    expect(await problems(body(StudentResultsQueryDto, { academicYearId: 'x' }))).toContainEqual({
      field: 'academicYearId',
      code: 'INVALID_FORMAT',
    });
  });
});
