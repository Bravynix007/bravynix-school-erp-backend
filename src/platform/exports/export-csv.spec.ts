import { cellText, csvHeader, csvLines } from './export-csv.js';

const csvOf = (header: string[], rows: Record<string, unknown>[]) =>
  csvHeader(header) + csvLines(header, rows);

describe('cellText', () => {
  it('writes nothing for an empty value and ISO 8601 in UTC for a moment', () => {
    expect(cellText(null)).toBe('');
    expect(cellText(undefined)).toBe('');
    expect(cellText(new Date('2026-12-23T05:30:00.000Z'))).toBe('2026-12-23T05:30:00.000Z');
  });

  it('writes numbers, booleans and dates kept as text as they are', () => {
    expect(cellText(42)).toBe('42');
    expect(cellText(true)).toBe('true');
    expect(cellText(false)).toBe('false');
    expect(cellText('2026-06-01')).toBe('2026-06-01');
  });

  it('writes JSON and arrays as JSON', () => {
    expect(cellText({ subject: 'Maths', marks: 91 })).toBe('{"subject":"Maths","marks":91}');
    expect(cellText(['a', 'b'])).toBe('["a","b"]');
  });

  it.each(['=HYPERLINK("http://x")', '+1+2', '-2+3', '@SUM(A1)', '\tTAB', '\rCR'])(
    'keeps a spreadsheet from running %j as a formula',
    (value) => {
      expect(cellText(value)).toBe(`'${value}`);
    },
  );

  it.each(['-50.00', '+91', '-7', '1500.50'])('leaves the plain number %j alone', (value) => {
    expect(cellText(value)).toBe(value);
  });
});

describe('csvHeader and csvLines', () => {
  it('writes a byte order mark, the header and one CRLF line per row, in header order', () => {
    const csv = csvOf(
      ['id', 'first_name', 'amount'],
      [
        { amount: '1500.00', first_name: 'Asha', id: 'a1' },
        { id: 'a2', first_name: null, amount: '-50.00' },
      ],
    );
    expect(csv).toBe('\uFEFFid,first_name,amount\r\na1,Asha,1500.00\r\na2,,-50.00\r\n');
  });

  it('quotes a cell with a comma, a quote, a line break or spaces at its ends, doubling quotes', () => {
    const csv = csvOf(
      ['a', 'b', 'c', 'd'],
      [{ a: 'Rao, K.', b: 'He said "yes"', c: 'line\nbreak', d: ' padded ' }],
    );
    expect(csv.split('\r\n')[1]).toBe('"Rao, K.","He said ""yes""","line\nbreak"," padded "');
  });

  it('keeps names in every Indian script as they are', () => {
    expect(csvOf(['name'], [{ name: 'अनन्या' }, { name: 'தமிழ்' }])).toBe(
      '\uFEFFname\r\nअनन्या\r\nதமிழ்\r\n',
    );
  });

  it('writes only the header for a table with no row', () => {
    expect(csvOf(['id', 'name'], [])).toBe('\uFEFFid,name\r\n');
    expect(csvLines(['id'], [])).toBe('');
  });

  it('quotes a header name that needs it', () => {
    expect(csvHeader(['a,b'])).toBe('\uFEFF"a,b"\r\n');
  });
});
