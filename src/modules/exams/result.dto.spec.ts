import { body, problems } from '../../../test/support/dto-validation.js';
import { SectionResultQueryDto } from './result.dto.js';

const uuid = '0192f3b0-0000-7000-8000-000000000001';

describe('SectionResultQueryDto', () => {
  it('takes a section', async () => {
    expect(await problems(body(SectionResultQueryDto, { sectionId: uuid }))).toEqual([]);
  });

  it('refuses a section that is missing or not an ID', async () => {
    expect(await problems(body(SectionResultQueryDto, {}))).toContainEqual({
      field: 'sectionId',
      code: 'REQUIRED',
    });
    expect(await problems(body(SectionResultQueryDto, { sectionId: 'x' }))).toContainEqual({
      field: 'sectionId',
      code: 'INVALID_FORMAT',
    });
  });
});
