import { body, problems } from '../../../test/support/dto-validation.js';
import { ScheduleDeletionDto } from './society-deletion.dto.js';

const institutionId = '0192b0e0-0000-7000-8000-000000000001';
const valid = { confirmName: 'Sunrise Trust', totpCode: '048213', version: 3 };

describe('ScheduleDeletionDto', () => {
  it('takes the name, the code and the version, with or without skipped exports', async () => {
    expect(await problems(body(ScheduleDeletionDto, valid))).toEqual([]);
    const full = await body(ScheduleDeletionDto, {
      ...valid,
      skippedExports: [{ institutionId, reason: 'The school does not want a copy' }],
    });
    expect(full.skippedExports?.[0]?.institutionId).toBe(institutionId);
  });

  const skipped = (entry: object) => ({ ...valid, skippedExports: [entry] });

  it.each([
    [{ ...valid, confirmName: undefined }, 'confirmName', 'REQUIRED'],
    [{ ...valid, confirmName: '' }, 'confirmName', 'REQUIRED'],
    [{ ...valid, totpCode: '48213' }, 'totpCode', 'INVALID_FORMAT'],
    [{ ...valid, totpCode: 482_130 }, 'totpCode', 'INVALID_TYPE'],
    [{ ...valid, version: undefined }, 'version', 'REQUIRED'],
    [{ ...valid, version: '3' }, 'version', 'INVALID_TYPE'],
    [skipped({ institutionId }), 'skippedExports[0].reason', 'REQUIRED'],
    [skipped({ institutionId, reason: '   ' }), 'skippedExports[0].reason', 'INVALID_FORMAT'],
    [skipped({ institutionId, reason: 'r'.repeat(501) }), 'skippedExports[0].reason', 'TOO_LONG'],
    [
      skipped({ institutionId: 'nope', reason: 'r' }),
      'skippedExports[0].institutionId',
      'INVALID_FORMAT',
    ],
    [
      {
        ...valid,
        skippedExports: [
          { institutionId, reason: 'one' },
          { institutionId, reason: 'two' },
        ],
      },
      'skippedExports',
      'INVALID_VALUE',
    ],
  ])('refuses %j', async (given, field, code) => {
    expect(await problems(body(ScheduleDeletionDto, given))).toContainEqual({ field, code });
  });
});
