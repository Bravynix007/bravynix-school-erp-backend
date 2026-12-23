import { AppException } from '../../common/http/app-exception.js';
import { exportFileName, legalReason } from './exports.rules.js';

function fieldErrorOf(run: () => unknown): unknown {
  let refusal: unknown;
  try {
    run();
  } catch (error) {
    refusal = error;
  }
  if (!(refusal instanceof AppException)) throw new Error('expected an AppException');
  return refusal.options;
}

describe('legalReason', () => {
  it('is null for an ordinary export, with includesSensitive false or left out', () => {
    expect(legalReason({})).toBeNull();
    expect(legalReason({ includesSensitive: false })).toBeNull();
  });

  it('refuses a reason on an ordinary export', () => {
    expect(fieldErrorOf(() => legalReason({ reason: 'A reason that is long' }))).toMatchObject({
      errors: [{ field: 'reason', code: 'FIELD_NOT_ALLOWED' }],
    });
    expect(
      fieldErrorOf(() =>
        legalReason({ includesSensitive: false, reason: 'A reason that is long' }),
      ),
    ).toMatchObject({ errors: [{ field: 'reason', code: 'FIELD_NOT_ALLOWED' }] });
  });

  it('needs a reason for a legal export', () => {
    expect(fieldErrorOf(() => legalReason({ includesSensitive: true }))).toMatchObject({
      errors: [{ field: 'reason', code: 'REQUIRED' }],
    });
  });

  it('takes a trimmed reason of 10 to 500 characters for a legal export', () => {
    expect(legalReason({ includesSensitive: true, reason: '  Court order 41/2026  ' })).toBe(
      'Court order 41/2026',
    );
    expect(
      fieldErrorOf(() => legalReason({ includesSensitive: true, reason: ' too short ' })),
    ).toMatchObject({
      errors: [{ field: 'reason', code: 'TOO_SHORT' }],
    });
    expect(
      fieldErrorOf(() => legalReason({ includesSensitive: true, reason: 'x'.repeat(501) })),
    ).toMatchObject({ errors: [{ field: 'reason', code: 'TOO_LONG' }] });
  });
});

describe('exportFileName', () => {
  it('says legal in the name of a legal export', () => {
    expect(exportFileName('SVHS-01', '2026-12-23', true)).toBe(
      'institution-export-legal-SVHS-01-2026-12-23.zip',
    );
  });

  it('names the ZIP after the Institution code and the day', () => {
    expect(exportFileName('SVHS-01', '2026-12-23', false)).toBe(
      'institution-export-SVHS-01-2026-12-23.zip',
    );
  });

  it('keeps only letters, digits and dashes of the code', () => {
    expect(exportFileName(' Sri Vidya/HS ', '2026-12-23', false)).toBe(
      'institution-export-Sri-Vidya-HS-2026-12-23.zip',
    );
    expect(exportFileName('***', '2026-12-23', false)).toBe(
      'institution-export-institution-2026-12-23.zip',
    );
  });
});
