import { body, problems } from '../../../test/support/dto-validation.js';
import { ListImportsQueryDto, StartImportDto } from './import.dto.js';

const id = (n: number) => `0192f3b0-0000-7000-8000-00000000000${n}`;
const start = { institutionId: id(1), importType: 1, fileId: id(2), academicYearId: id(3) };

describe('StartImportDto', () => {
  it.each([
    ['a student import with its year', start],
    ['a check of a student file', { ...start, checkOnly: true }],
    ['a staff import, which names no year', { ...start, importType: 2, academicYearId: undefined }],
  ])('takes %s', async (_name, fields) => {
    expect(await problems(body(StartImportDto, fields))).toEqual([]);
  });

  it.each([
    ['no Institution', { ...start, institutionId: undefined }, 'institutionId'],
    ['no file', { ...start, fileId: undefined }, 'fileId'],
    ['a year that is not an ID', { ...start, academicYearId: 'x' }, 'academicYearId'],
    ['a file that is not an ID', { ...start, fileId: 'x' }, 'fileId'],
    ['another kind of import', { ...start, importType: 3 }, 'importType'],
    ['a check asked for as text', { ...start, checkOnly: 'true' }, 'checkOnly'],
    ['an import type sent as text', { ...start, importType: '1' }, 'importType'],
  ])('refuses %s', async (_name, fields, field) => {
    const found = await problems(body(StartImportDto, fields));
    expect(found.map((p) => p.field)).toContain(field);
  });
});

describe('ListImportsQueryDto', () => {
  it('needs the Institution and takes a page', async () => {
    expect(
      await problems(body(ListImportsQueryDto, { institutionId: id(1), page: '2', limit: '10' })),
    ).toEqual([]);
    const found = await problems(body(ListImportsQueryDto, {}));
    expect(found.map((p) => p.field)).toEqual(['institutionId']);
  });
});
