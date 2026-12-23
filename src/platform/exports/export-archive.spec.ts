import { unzipSync } from 'fflate';
import { ExportArchive } from './export-archive.js';

describe('ExportArchive', () => {
  it('holds each file with all the text written to it, in pieces', () => {
    const archive = new ExportArchive(new Date('2026-12-23T05:00:00.000Z'));
    const manifest = archive.file('manifest.json');
    manifest.write('{"a":1}\n');
    manifest.end();
    const students = archive.file('students.csv');
    students.write('\uFEFFid\r\n');
    students.write('अ\r\n');
    students.write('b\r\n');
    students.end();
    const zip = archive.finish();

    expect(zip.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const files = unzipSync(zip);
    expect(Object.keys(files)).toEqual(['manifest.json', 'students.csv']);
    expect(Buffer.from(files['manifest.json']!).toString('utf8')).toBe('{"a":1}\n');
    expect(Buffer.from(files['students.csv']!).toString('utf8')).toBe('\uFEFFid\r\nअ\r\nb\r\n');
  });

  it('compresses the text as it is written', () => {
    const archive = new ExportArchive(new Date());
    const file = archive.file('rows.csv');
    for (let i = 0; i < 1000; i += 1) file.write('same line of text,1,2,3\r\n');
    file.end();
    expect(archive.finish().length).toBeLessThan(1000);
  });

  it('refuses two files of the same name', () => {
    const archive = new ExportArchive(new Date());
    archive.file('a.csv').end();
    expect(() => archive.file('a.csv')).toThrow(/a\.csv/);
  });
});
