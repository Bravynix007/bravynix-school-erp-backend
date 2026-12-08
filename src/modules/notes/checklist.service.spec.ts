import { RoleCode } from '../../common/auth/roles.js';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { FixedClock } from '../../common/time/clock.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import { ChecklistService } from './checklist.service.js';
import type {
  ChecklistItemRow,
  ChecklistRepository,
  ChecklistRow,
  ChecklistWithCounts,
} from './notes.repository.js';

const PERSON = '00000000-0000-4000-8000-000000000001';
const LIST = '00000000-0000-4000-8000-000000000002';
const principal = { personId: PERSON, roleCode: RoleCode.TeacherStaff } as Principal;
const at = new Date('2026-12-08T04:00:00.000Z');

const row = (fields: Partial<ChecklistRow> = {}): ChecklistRow =>
  ({ id: LIST, title: 'Trip', created_at: at, updated_at: at, ...fields }) as ChecklistRow;
const item = (id: string, done: boolean, position: number, text = id): ChecklistItemRow =>
  ({
    id,
    position,
    item_text: text,
    is_done: done,
    done_at: done ? at : null,
  }) as ChecklistItemRow;

function build(items: ChecklistItemRow[] = [item('a', false, 1), item('b', true, 2)]) {
  const database = {
    transaction: vi
      .fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>()
      .mockImplementation((_tenant: unknown, work: (tx: Tx) => unknown) => work({} as Tx)),
  };
  const checklists = {
    list: vi
      .fn<ChecklistRepository['list']>()
      .mockResolvedValue([{ ...row(), done: 1, total: 2 }] as ChecklistWithCounts[]),
    find: vi.fn<ChecklistRepository['find']>().mockResolvedValue(row()),
    items: vi.fn<ChecklistRepository['items']>().mockResolvedValue(items),
    insert: vi.fn<ChecklistRepository['insert']>().mockResolvedValue(undefined),
    insertItems: vi.fn<ChecklistRepository['insertItems']>().mockResolvedValue(undefined),
    tail: vi.fn<ChecklistRepository['tail']>().mockResolvedValue({ next: 3, count: 2 }),
    touch: vi.fn<ChecklistRepository['touch']>().mockResolvedValue(undefined),
    delete: vi.fn<ChecklistRepository['delete']>().mockResolvedValue(true),
    updateItem: vi.fn<ChecklistRepository['updateItem']>().mockResolvedValue(true),
    deleteItem: vi.fn<ChecklistRepository['deleteItem']>().mockResolvedValue(true),
    markAllDone: vi.fn<ChecklistRepository['markAllDone']>().mockResolvedValue(true),
  };
  const service = new ChecklistService(
    database as unknown as DatabaseService,
    checklists as unknown as ChecklistRepository,
    new FixedClock(at),
  );
  return { service, checklists, database };
}

describe('ChecklistService', () => {
  it('lists the checklists as cards with their progress, under the caller’s own tenant', async () => {
    const { service, database } = build();
    const result = await service.list(principal);
    expect(result.data).toEqual([
      expect.objectContaining({
        id: LIST,
        title: 'Trip',
        progress: { done: 1, total: 2, percent: 50 },
        status: 1,
      }),
    ]);
    expect(database.transaction).toHaveBeenCalledWith(
      { personId: PERSON, roleCode: RoleCode.TeacherStaff },
      expect.any(Function),
    );
  });

  it('creates a checklist with its items and answers it with them', async () => {
    const { service, checklists } = build();
    const result = await service.create(principal, { title: 'Trip', items: ['Tickets', 'Bags'] });
    expect(result.data.items).toHaveLength(2);
    expect(checklists.insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: PERSON, title: 'Trip' }),
      [expect.objectContaining({ text: 'Tickets' }), expect.objectContaining({ text: 'Bags' })],
      at,
    );
  });

  it('gets a checklist with its items, and refuses one that is not the caller’s', async () => {
    const { service, checklists } = build();
    expect((await service.get(principal, LIST)).items).toHaveLength(2);
    checklists.find.mockResolvedValue(undefined);
    await expect(service.get(principal, LIST)).rejects.toBeInstanceOf(AppException);
  });

  it('renames only when the title is new', async () => {
    const { service, checklists } = build();
    await service.rename(principal, LIST, { title: 'Trip' });
    expect(checklists.touch).not.toHaveBeenCalled();
    await service.rename(principal, LIST, { title: 'Holiday' });
    expect(checklists.touch).toHaveBeenCalledWith(expect.anything(), LIST, at, 'Holiday');
  });

  it('deletes a checklist, and says 404 for one that is gone', async () => {
    const { service, checklists } = build();
    expect(await service.delete(principal, LIST)).toEqual({ id: LIST });
    checklists.delete.mockResolvedValue(false);
    await expect(service.delete(principal, LIST)).rejects.toBeInstanceOf(AppException);
  });

  it('adds an item at the end, and refuses a hundred and first', async () => {
    const { service, checklists } = build();
    const added = await service.addItem(principal, LIST, { text: 'Camera' });
    expect(added.data.items).toHaveLength(2);
    expect(checklists.insertItems).toHaveBeenCalledWith(
      expect.anything(),
      LIST,
      [expect.objectContaining({ text: 'Camera' })],
      3,
      at,
    );
    checklists.tail.mockResolvedValue({ next: 101, count: 100 });
    await expect(service.addItem(principal, LIST, { text: 'One more' })).rejects.toMatchObject({
      options: { errors: [expect.objectContaining({ field: 'text', code: 'TOO_MANY' })] },
    });
  });

  it('ticks, rewords and leaves an unchanged item alone, and refuses an item of another checklist', async () => {
    const { service, checklists } = build();
    await service.updateItem(principal, LIST, 'a', { isDone: true, text: 'Tickets' });
    expect(checklists.updateItem).toHaveBeenCalledWith(
      expect.anything(),
      LIST,
      'a',
      { text: 'Tickets', isDone: true },
      at,
    );
    checklists.updateItem.mockClear();
    await service.updateItem(principal, LIST, 'b', { isDone: true });
    expect(checklists.updateItem).not.toHaveBeenCalled();
    await expect(
      service.updateItem(principal, LIST, 'zzz', { isDone: true }),
    ).rejects.toBeInstanceOf(AppException);
  });

  it('removes an item, and says 404 when it was not there', async () => {
    const { service, checklists } = build();
    await service.removeItem(principal, LIST, 'a');
    expect(checklists.touch).toHaveBeenCalledWith(expect.anything(), LIST, at);
    checklists.deleteItem.mockResolvedValue(false);
    await expect(service.removeItem(principal, LIST, 'a')).rejects.toBeInstanceOf(AppException);
  });

  it('marks all done, and touches the checklist only when something changed', async () => {
    const { service, checklists } = build();
    await service.markAllDone(principal, LIST);
    expect(checklists.touch).toHaveBeenCalledTimes(1);
    checklists.touch.mockClear();
    checklists.markAllDone.mockResolvedValue(false);
    await service.markAllDone(principal, LIST);
    expect(checklists.touch).not.toHaveBeenCalled();
  });

  it('says 404 for a write on a checklist that is not the caller’s', async () => {
    const { service, checklists } = build();
    checklists.find.mockResolvedValue(undefined);
    await expect(service.markAllDone(principal, LIST)).rejects.toBeInstanceOf(AppException);
  });
});
