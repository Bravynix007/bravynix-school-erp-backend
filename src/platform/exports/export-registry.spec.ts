import { ExportRegistry } from './export-registry.js';

describe('ExportRegistry', () => {
  it('lists the written tables by name, each with the module that owns it', () => {
    const registry = new ExportRegistry();
    registry.add('people', [{ table: 'students', omit: ['search_text'] }]);
    registry.add('academic-setup', [{ table: 'classes' }, { table: 'academic_years' }]);
    expect(registry.tables()).toEqual([
      { table: 'academic_years', module: 'academic-setup' },
      { table: 'classes', module: 'academic-setup' },
      { table: 'students', omit: ['search_text'], module: 'people' },
    ]);
  });

  it('knows every table decided on, written or left out', () => {
    const registry = new ExportRegistry();
    registry.add('people', [{ table: 'students' }], { import_runs: 'machinery' });
    expect(registry.decided()).toEqual(new Set(['students', 'import_runs']));
    expect(registry.tables().map((t) => t.table)).toEqual(['students']);
  });

  it('refuses a second rule for a table, written or left out', () => {
    const registry = new ExportRegistry();
    registry.add('people', [{ table: 'students' }], { import_runs: 'machinery' });
    expect(() => registry.add('other', [{ table: 'students' }])).toThrow(/students/);
    expect(() => registry.add('other', [], { import_runs: 'again' })).toThrow(/import_runs/);
    expect(() => registry.add('other', [{ table: 'import_runs' }])).toThrow(/import_runs/);
  });
});
