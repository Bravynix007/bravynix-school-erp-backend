import { postalAddress, printedPhone } from './letterhead.js';

describe('postalAddress', () => {
  const full = {
    line1: '12 Temple Road',
    line2: 'Jayanagar',
    city: 'Bengaluru',
    pincode: '560041',
  };

  it('writes the address on one line, the pincode beside the city', () => {
    expect(postalAddress(full)).toBe('12 Temple Road, Jayanagar, Bengaluru 560041');
  });

  it('leaves out the parts the profile does not have', () => {
    expect(postalAddress({ ...full, line2: null, city: undefined })).toBe('12 Temple Road, 560041');
    expect(postalAddress({ ...full, pincode: null })).toBe('12 Temple Road, Jayanagar, Bengaluru');
  });

  it('is null when there is nothing to write', () => {
    expect(postalAddress({ line1: null, line2: null, city: undefined, pincode: null })).toBeNull();
  });
});

describe('printedPhone', () => {
  it('writes an Indian mobile number in two groups of five', () => {
    expect(printedPhone('91', '9000000000', null)).toBe('+91 90000 00000');
  });

  it('writes any other number whole, after its country code when it has one', () => {
    expect(printedPhone('1', '2025550100', null)).toBe('+1 2025550100');
    expect(printedPhone('91', '80000000', null)).toBe('+91 80000000');
    expect(printedPhone(null, '9000000000', null)).toBe('9000000000');
  });

  it('falls back to the telephone number, and to nothing', () => {
    expect(printedPhone('91', null, '080 0000 0000')).toBe('080 0000 0000');
    expect(printedPhone(null, null, null)).toBeNull();
  });
});
