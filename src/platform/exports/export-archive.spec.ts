import { unzipSync } from 'fflate';
import { zipOf } from './export-archive.js';

describe('zipOf', () => {
  it('holds each file with its text', () => {
    const zip = zipOf(
      [
        { name: 'manifest.json', text: '{"a":1}\n' },
        { name: 'students.csv', text: '\uFEFFid\r\nअ\r\n' },
      ],
      new Date('2026-12-23T05:00:00.000Z'),
    );
    expect(zip.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const files = unzipSync(zip);
    expect(Object.keys(files)).toEqual(['manifest.json', 'students.csv']);
    expect(Buffer.from(files['students.csv']!).toString('utf8')).toBe('\uFEFFid\r\nअ\r\n');
  });

  it('refuses two files of the same name', () => {
    expect(() =>
      zipOf(
        [
          { name: 'a.csv', text: '' },
          { name: 'a.csv', text: '' },
        ],
        new Date(),
      ),
    ).toThrow(/a\.csv/);
  });
});
