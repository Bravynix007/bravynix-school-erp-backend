import type { Tx } from '../../platform/database/index.js';
import { ClassDirectory } from './class-directory.js';
import type { ClassRepository } from './class.repository.js';

const tx = {} as Tx;
const build = (found?: { institutionId: string; isLast: boolean }) => {
  const isLast = vi.fn<ClassRepository['isLast']>().mockResolvedValue(found);
  return { directory: new ClassDirectory({ isLast } as unknown as ClassRepository), isLast };
};

describe('ClassDirectory.isLast', () => {
  it('says whether the class is the last of the Institution', async () => {
    const last = build({ institutionId: 'institution-1', isLast: true });
    expect(await last.directory.isLast(tx, 'class-1', 'institution-1')).toBe(true);
    expect(last.isLast).toHaveBeenCalledWith(tx, 'class-1');
    const other = build({ institutionId: 'institution-1', isLast: false });
    expect(await other.directory.isLast(tx, 'class-1', 'institution-1')).toBe(false);
  });

  it('is undefined for a class the caller cannot see, and for one of another Institution', async () => {
    expect(await build().directory.isLast(tx, 'class-1', 'institution-1')).toBeUndefined();
    const abroad = build({ institutionId: 'institution-2', isLast: true });
    expect(await abroad.directory.isLast(tx, 'class-1', 'institution-1')).toBeUndefined();
  });
});

const orders = (entries: [string, { institutionId: string; order: number }][]) => {
  const read = vi.fn<ClassRepository['orders']>().mockResolvedValue(new Map(entries));
  return { directory: new ClassDirectory({ orders: read } as unknown as ClassRepository), read };
};

describe('ClassDirectory.isBelow', () => {
  it('says whether the class comes before the other in the order of the predefined classes', async () => {
    const t = orders([
      ['class-8', { institutionId: 'institution-1', order: 8 }],
      ['class-9', { institutionId: 'institution-1', order: 9 }],
    ]);
    expect(await t.directory.isBelow(tx, 'class-8', 'class-9', 'institution-1')).toBe(true);
    expect(await t.directory.isBelow(tx, 'class-9', 'class-8', 'institution-1')).toBe(false);
    expect(t.read).toHaveBeenCalledWith(tx, ['class-8', 'class-9']);
  });

  it('is not below a class of the same predefined class, such as another stream of the year', async () => {
    const t = orders([
      ['pcmc', { institutionId: 'institution-1', order: 21 }],
      ['pcmb', { institutionId: 'institution-1', order: 21 }],
    ]);
    expect(await t.directory.isBelow(tx, 'pcmc', 'pcmb', 'institution-1')).toBe(false);
  });

  it('is undefined when either class cannot be seen or belongs to another Institution', async () => {
    const one = { institutionId: 'institution-1', order: 8 };
    expect(
      await orders([['a', one]]).directory.isBelow(tx, 'a', 'b', 'institution-1'),
    ).toBeUndefined();
    expect(
      await orders([['b', one]]).directory.isBelow(tx, 'a', 'b', 'institution-1'),
    ).toBeUndefined();
    const abroad = { institutionId: 'institution-2', order: 9 };
    expect(
      await orders([
        ['a', one],
        ['b', abroad],
      ]).directory.isBelow(tx, 'a', 'b', 'institution-1'),
    ).toBeUndefined();
  });
});

describe('ClassDirectory.ofPredefined', () => {
  it('gives the classes made from the predefined ones as a set', async () => {
    const idsOfPredefined = vi
      .fn<ClassRepository['idsOfPredefined']>()
      .mockResolvedValue(['class-1', 'class-2']);
    const directory = new ClassDirectory({ idsOfPredefined } as unknown as ClassRepository);
    expect(await directory.ofPredefined(tx, ['p-1', 'p-2'])).toEqual(
      new Set(['class-1', 'class-2']),
    );
    expect(idsOfPredefined).toHaveBeenCalledWith(tx, ['p-1', 'p-2']);
  });
});

describe('ClassDirectory.predefinedOf', () => {
  it('gives the predefined class of each class', async () => {
    const made = new Map([['class-1', 'p-1']]);
    const predefinedIdsOf = vi.fn<ClassRepository['predefinedIdsOf']>().mockResolvedValue(made);
    const directory = new ClassDirectory({ predefinedIdsOf } as unknown as ClassRepository);
    expect(await directory.predefinedOf(tx, ['class-1'])).toBe(made);
    expect(predefinedIdsOf).toHaveBeenCalledWith(tx, ['class-1']);
  });
});

const findClass = (found?: { institution_id: string; display_name: string }) => {
  const read = vi.fn<ClassRepository['find']>().mockResolvedValue(found as never);
  return { directory: new ClassDirectory({ find: read } as unknown as ClassRepository), read };
};

describe('ClassDirectory.displayNameOf', () => {
  it('is the name the class is shown with', async () => {
    const t = findClass({ institution_id: 'institution-1', display_name: '9th Grade' });
    expect(await t.directory.displayNameOf(tx, 'class-9', 'institution-1')).toBe('9th Grade');
    expect(t.read).toHaveBeenCalledWith(tx, 'class-9');
  });

  it('is undefined for a class the caller cannot see, and for one of another Institution', async () => {
    expect(
      await findClass().directory.displayNameOf(tx, 'class-9', 'institution-1'),
    ).toBeUndefined();
    const abroad = findClass({ institution_id: 'institution-2', display_name: '9th Grade' });
    expect(await abroad.directory.displayNameOf(tx, 'class-9', 'institution-1')).toBeUndefined();
  });
});
