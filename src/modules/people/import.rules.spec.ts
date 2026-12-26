import { cut, phoneDigits, quoted, rowError, splitName } from './import.rules.js';

const header = ['Name', 'Phone'];
const at = (column: string | null) => ({ column, message: 'no', fix: 'do' });

describe('rowError', () => {
  it('carries the row and what the file holds in the column at fault', () => {
    expect(rowError(header, { row: 4, cells: ['Asha', ' 12 '] }, at('Phone'))).toEqual({
      row: 4,
      column: 'Phone',
      value: '12',
      message: 'no',
      fix: 'do',
    });
  });

  it.each([
    ['the whole row', null, ['Asha', '12']],
    ['an empty cell', 'Phone', ['Asha', ' ']],
    ['a cell the row does not have', 'Phone', ['Asha']],
  ])('has no value for %s', (_name, column, cells) => {
    expect(rowError(header, { row: 2, cells }, at(column)).value).toBeNull();
  });

  it('keeps at most 254 characters of a value', () => {
    const long = rowError(header, { row: 2, cells: ['a'.repeat(300), ''] }, at('Name'));
    expect(long.value).toHaveLength(254);
  });
});

describe('cut', () => {
  it('keeps a text of up to 254 characters whole', () => {
    expect(cut('a'.repeat(254))).toHaveLength(254);
    expect(quoted('9th')).toBe("'9th'");
    expect(quoted('a'.repeat(300))).toBe(`'${'a'.repeat(254)}'`);
  });

  it('drops a character that the limit would halve, and keeps one that ends on it', () => {
    expect(cut(`${'a'.repeat(253)}😀b`)).toBe('a'.repeat(253));
    expect(cut(`${'a'.repeat(252)}😀b`)).toBe(`${'a'.repeat(252)}😀`);
  });
});

describe('splitName', () => {
  it('splits at the last space and tidies the spaces', () => {
    expect(splitName('  Asha   Devi  Rao ')).toEqual({ firstName: 'Asha Devi', lastName: 'Rao' });
    expect(splitName('Asha')).toEqual({ firstName: 'Asha', lastName: null });
  });
});

describe('phoneDigits', () => {
  it.each([
    ['9876543210', '9876543210'],
    ['98765 43210', '9876543210'],
    ['98765-43210', '9876543210'],
    ['+91 98765 43210', '9876543210'],
    ['+919876543210', '9876543210'],
    ['919876543210', '9876543210'],
    ['91 98765 43210', '9876543210'],
    // Ten digits are the number itself, though it starts with 91.
    ['9123456780', '9123456780'],
  ])('reads %s as %s', (typed, digits) => {
    expect(phoneDigits(typed)).toBe(digits);
  });

  it.each([
    '',
    '1234567',
    '123456789',
    '09876543210',
    '98765432100',
    '+9876543210',
    '+91919876543210',
    '+44 7911 123456',
    '98765x43210',
  ])('refuses %s', (typed) => {
    expect(phoneDigits(typed)).toBeNull();
  });
});
