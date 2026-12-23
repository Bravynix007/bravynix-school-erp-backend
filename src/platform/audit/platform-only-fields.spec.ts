import { PLATFORM_ONLY_FIELDS, withoutPlatformOnly } from './platform-only-fields.js';

describe('withoutPlatformOnly', () => {
  it('takes the note off a price entry and keeps the rest', () => {
    expect(
      withoutPlatformOnly('institution_price_rate', {
        rate_per_student_amount: '40.00',
        effective_from_date: '2026-04-01',
        note: 'ours',
      }),
    ).toEqual({ rate_per_student_amount: '40.00', effective_from_date: '2026-04-01' });
  });

  it('takes the count note and the cancel reason off a due entry, and keeps the adjustment note', () => {
    expect(
      withoutPlatformOnly('platform_due', {
        student_count_note: 'ours',
        cancel_reason: null,
        adjustment_note: 'theirs',
        total_amount: '400.00',
      }),
    ).toEqual({ adjustment_note: 'theirs', total_amount: '400.00' });
  });

  it('leaves a field of the same name alone on any other record', () => {
    const receipt = { note: 'paid at the desk', cancel_reason: 'entered twice' };
    expect(withoutPlatformOnly('fee_receipt', receipt)).toBe(receipt);
    expect(withoutPlatformOnly(null, receipt)).toBe(receipt);
  });

  it('passes an entry with no values through', () => {
    expect(withoutPlatformOnly('platform_due', null)).toBeNull();
  });

  it('names each entity type once, so no table hides another’s fields', () => {
    const types = Object.values(PLATFORM_ONLY_FIELDS).map((fields) => fields.entityType);
    expect(new Set(types).size).toBe(types.length);
  });
});
