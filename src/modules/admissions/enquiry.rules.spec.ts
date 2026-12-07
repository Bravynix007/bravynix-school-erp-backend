import { describe, expect, it } from 'vitest';
import { AppException } from '../../common/http/app-exception.js';
import { canConvert, followUpDateFor, isOpen, requireNotConverted } from './enquiry.rules.js';

const TODAY = '2026-12-10';

describe('followUpDateFor', () => {
  it('keeps the date of an open enquiry, today or later', () => {
    expect(followUpDateFor(1, '2026-12-10', null, TODAY)).toBe('2026-12-10');
    expect(followUpDateFor(4, '2027-01-02', '2026-12-12', TODAY)).toBe('2027-01-02');
  });

  it('keeps the date it had when none is sent, and takes a null away', () => {
    expect(followUpDateFor(2, undefined, '2026-12-12', TODAY)).toBe('2026-12-12');
    expect(followUpDateFor(2, null, '2026-12-12', TODAY)).toBeNull();
  });

  it('refuses a past date for an open status (OUT_OF_RANGE on followUpDate)', () => {
    for (const status of [1, 2, 3, 4]) {
      expect(() => followUpDateFor(status, '2026-12-09', null, TODAY)).toThrow(AppException);
    }
    const thrown = (() => {
      try {
        followUpDateFor(1, '2026-12-09', null, TODAY);
      } catch (error) {
        return error as AppException;
      }
      return null;
    })();
    expect(thrown?.options.errors).toEqual([
      expect.objectContaining({ field: 'followUpDate', code: 'OUT_OF_RANGE' }),
    ]);
  });

  it('keeps the old date of an Admitted enquiry and clears it for Not interested and Closed', () => {
    expect(followUpDateFor(5, undefined, '2026-12-12', TODAY)).toBe('2026-12-12');
    expect(followUpDateFor(5, '2026-12-01', null, TODAY)).toBe('2026-12-01');
    expect(followUpDateFor(6, '2026-12-20', '2026-12-12', TODAY)).toBeNull();
    expect(followUpDateFor(7, undefined, '2026-12-12', TODAY)).toBeNull();
  });
});

describe('enquiry state', () => {
  it('calls 1 to 4 open', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(isOpen)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  it('offers Convert only to an Admitted enquiry not converted yet', () => {
    expect(canConvert({ enquiry_status: 5, converted_student_id: null })).toBe(true);
    expect(canConvert({ enquiry_status: 5, converted_student_id: 's' })).toBe(false);
    expect(canConvert({ enquiry_status: 4, converted_student_id: null })).toBe(false);
  });

  it('refuses a converted enquiry with 409 ENQUIRY_ALREADY_CONVERTED', () => {
    expect(() => requireNotConverted({ converted_student_id: null })).not.toThrow();
    expect(() => requireNotConverted({ converted_student_id: 's' })).toThrow(
      expect.objectContaining({ status: 409, code: 'ENQUIRY_ALREADY_CONVERTED' }) as never,
    );
  });
});
