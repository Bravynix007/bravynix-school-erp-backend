import { phoneDigits, rowError, splitName } from './import.rules.js';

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
    ['123456', '123456'],
  ])('reads %s as %s', (typed, digits) => {
    expect(phoneDigits(typed)).toBe(digits);
  });

  it.each(['', '12345', '1234567890123456', '+44 7911 123456', '98765x43210'])(
    'refuses %s',
    (typed) => {
      expect(phoneDigits(typed)).toBeNull();
    },
  );
});
