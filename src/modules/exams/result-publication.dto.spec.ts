import { body, problems } from '../../../test/support/dto-validation.js';
import { PublishResultDto, WithdrawResultDto } from './result-publication.dto.js';

const uuid = '0192f3b0-0000-7000-8000-000000000001';

describe('PublishResultDto', () => {
  it('takes a section', async () => {
    expect(await problems(body(PublishResultDto, { sectionId: uuid }))).toEqual([]);
  });

  it('refuses a section that is missing or not an ID', async () => {
    expect(await problems(body(PublishResultDto, {}))).toContainEqual({
      field: 'sectionId',
      code: 'REQUIRED',
    });
    expect(await problems(body(PublishResultDto, { sectionId: 'x' }))).toContainEqual({
      field: 'sectionId',
      code: 'INVALID_FORMAT',
    });
  });
});

describe('WithdrawResultDto', () => {
  it('takes a reason of 1 to 500 characters', async () => {
    expect(await problems(body(WithdrawResultDto, { reason: 'Wrong marks' }))).toEqual([]);
    expect(await problems(body(WithdrawResultDto, { reason: 'x'.repeat(500) }))).toEqual([]);
  });

  it.each([
    [{}, 'REQUIRED'],
    [{ reason: 7 }, 'INVALID_TYPE'],
    [{ reason: '' }, 'REQUIRED'],
    [{ reason: '   ' }, 'INVALID_FORMAT'],
    [{ reason: 'x'.repeat(501) }, 'TOO_LONG'],
  ])('refuses %j with %s', async (value, code) => {
    expect(await problems(body(WithdrawResultDto, value))).toContainEqual(
      expect.objectContaining({ field: 'reason', code }),
    );
  });
});
