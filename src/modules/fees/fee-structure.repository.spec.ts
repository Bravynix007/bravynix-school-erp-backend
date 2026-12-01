import { sqlRecorder } from '../../../test/support/sql-recorder.js';
import { FeeStructureRepository } from './fee-structure.repository.js';

const repository = new FeeStructureRepository();

describe('FeeStructureRepository', () => {
  it('finds a structure by its row, locking it only when it is about to change', async () => {
    const plain = sqlRecorder();
    await repository.find(plain.tx, 'structure-1');
    expect(plain.queries[0]!.sql).not.toContain('for update');
    const locked = sqlRecorder();
    await repository.find(locked.tx, 'structure-1', true);
    expect(locked.queries[0]!.sql).toMatch(/where "id" = \$1 for update$/);
  });

  it('finds the active structure of a whole class, and of a section', async () => {
    const forClass = sqlRecorder();
    await repository.classStructure(forClass.tx, 'year-1', 'class-1');
    expect(forClass.queries[0]!.sql).toContain('"section_id" is null and "status" = $3');
    expect(forClass.queries[0]!.parameters).toEqual(['year-1', 'class-1', 1]);
    const held = sqlRecorder();
    await repository.classStructure(held.tx, 'year-1', 'class-1', true);
    expect(held.queries[0]!.sql).toMatch(/for update$/);
    const forSection = sqlRecorder();
    await repository.sectionStructure(forSection.tx, 'year-1', 'section-1');
    expect(forSection.queries[0]!.sql).toContain('"section_id" = $2 and "status" = $3');
  });

  it('lists the sections of a class that have a structure of their own', async () => {
    const { tx, queries } = sqlRecorder([[{ section_id: 's1' }, { section_id: 's2' }]]);
    expect(await repository.sectionsWithStructure(tx, 'year-1', 'class-1')).toEqual(
      new Set(['s1', 's2']),
    );
    expect(queries[0]!.sql).toContain('"section_id" is not null');
  });

  it('holds a class of a year with one transaction lock named by the Institution, the year and the class', async () => {
    const { tx, queries } = sqlRecorder();
    await repository.lockClass(tx, 'inst-1', 'year-1', 'class-1');
    expect(queries[0]!.sql).toContain('pg_advisory_xact_lock');
    expect(queries[0]!.parameters).toEqual(['fees:inst-1:year-1:class-1']);
  });

  it('lists the active categories in the order the admin set, and the plan by number', async () => {
    const categories = sqlRecorder();
    await repository.categories(categories.tx, 'structure-1');
    expect(categories.queries[0]!.sql).toMatch(/"status" = \$2 order by "display_order", "id"$/);
    const plan = sqlRecorder();
    await repository.instalments(plan.tx, 'structure-1');
    expect(plan.queries[0]!.sql).toMatch(/order by "instalment_no"$/);
  });

  it('holds a class structure: the class, then the structure itself under the lock, and nothing else', async () => {
    const { tx, queries } = sqlRecorder([[], [{ id: 's1', status: 1 }]]);
    const seen = {
      id: 's1',
      institution_id: 'i1',
      academic_year_id: 'y1',
      class_id: 'c1',
      section_id: null,
    };
    expect(await repository.hold(tx, seen as never)).toEqual({ id: 's1', status: 1 });
    expect(queries).toHaveLength(2);
    expect(queries[0]!.sql).toContain('pg_advisory_xact_lock');
    expect(queries[1]!.sql).toMatch(/where "id" = \$1 for update$/);
  });

  it('holds a section structure after the class structure of its class, and answers nothing for one that was deactivated', async () => {
    const { tx, queries } = sqlRecorder([
      [],
      [{ id: 'class-structure' }],
      [{ id: 's2', status: 0 }],
    ]);
    const seen = {
      id: 's2',
      institution_id: 'i1',
      academic_year_id: 'y1',
      class_id: 'c1',
      section_id: 'sec1',
    };
    expect(await repository.hold(tx, seen as never)).toBeUndefined();
    expect(queries).toHaveLength(3);
    expect(queries[0]!.sql).toContain('pg_advisory_xact_lock');
    expect(queries[1]!.sql).toContain('"section_id" is null and "status" = $3');
    expect(queries[1]!.sql).toMatch(/for update$/);
    expect(queries[2]!.parameters).toEqual(['s2']);
  });
});
