import { ExportRegistry } from './export-registry.js';

describe('ExportRegistry', () => {
  it('lists the written tables by name, each with the module that owns it', () => {
    const registry = new ExportRegistry();
    registry.add('people', [{ table: 'students', purge: 'delete', omit: ['search_text'] }]);
    registry.add('academic-setup', [
      { table: 'classes', purge: 'delete' },
      { table: 'academic_years', purge: 'delete' },
    ]);
    expect(registry.tables()).toEqual([
      { table: 'academic_years', purge: 'delete', module: 'academic-setup' },
      { table: 'classes', purge: 'delete', module: 'academic-setup' },
      { table: 'students', purge: 'delete', omit: ['search_text'], module: 'people' },
    ]);
  });

  it('knows every table decided on, written or left out', () => {
    const registry = new ExportRegistry();
    registry.add('people', [{ table: 'students', purge: 'delete' }], {
      import_runs: { purge: 'delete', reason: 'machinery' },
    });
    expect(registry.decided()).toEqual(new Set(['students', 'import_runs']));
    expect(registry.tables().map((t) => t.table)).toEqual(['students']);
  });

  it('refuses a second rule for a table, written or left out', () => {
    const registry = new ExportRegistry();
    registry.add('people', [{ table: 'students', purge: 'delete' }], {
      import_runs: { purge: 'delete', reason: 'machinery' },
    });
    expect(() => registry.add('other', [{ table: 'students', purge: 'keep' }])).toThrow(/students/);
    expect(() =>
      registry.add('other', [], { import_runs: { purge: 'keep', reason: 'again' } }),
    ).toThrow(/import_runs/);
    expect(() => registry.add('other', [{ table: 'import_runs', purge: 'keep' }])).toThrow(
      /import_runs/,
    );
  });

  it('says what a Society’s deletion does with each table, written or left out', () => {
    const registry = new ExportRegistry();
    registry.add('platform-billing', [{ table: 'platform_dues', purge: 'keep' }], {
      jobs: { purge: 'delete', reason: 'machinery' },
    });
    expect([...registry.purgeRules()]).toEqual([
      ['platform_dues', 'keep'],
      ['jobs', 'delete'],
    ]);
  });
});
