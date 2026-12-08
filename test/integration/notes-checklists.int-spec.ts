import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit } from '../support/school-kit.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');

interface Note {
  id: string;
  title: string | null;
  content: string;
  isPinned: boolean;
  createdAt: string;
  updatedAt: string;
}
interface Checklist {
  id: string;
  title: string;
  progress: { done: number; total: number; percent: number };
  status: number;
  updatedAt: string;
  items?: { id: string; position: number; text: string; isDone: boolean; doneAt: string | null }[];
}

/**
 * NOTE-01 to NOTE-04 and CHK-01 to CHK-09 (API design 9.10, PRD 7.10): a person's own notes and checklists, private to
 * them whoever else is in their Society.
 */
describe('notes and checklists', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let adminToken: string;
  let me: SignedInPerson;
  let colleague: SignedInPerson;
  let otherOwner: SignedInPerson;

  const noteList = async (who = me) =>
    (await api('get', '/v1/notes', who.token)).body.data as unknown as Note[];
  const addNote = async (fields: object = {}, who = me) => {
    const res = await api('post', '/v1/notes', who.token, { content: 'Buy chalk', ...fields });
    expect(res.status).toBe(201);
    return res.body.data as unknown as Note;
  };
  const checklistList = async (who = me) =>
    (await api('get', '/v1/checklists', who.token)).body.data as unknown as Checklist[];
  const addChecklist = async (items: string[] = ['Chairs', 'Flowers', 'Tables'], who = me) => {
    const res = await api('post', '/v1/checklists', who.token, { title: 'Open day', items });
    expect(res.status).toBe(201);
    return res.body.data as unknown as Checklist;
  };
  const fields = (res: Awaited<ReturnType<typeof api>>) =>
    Object.fromEntries((res.body.errors ?? []).map((e) => [e.field, e.code]));

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    t = await createTestApp({ imports: [FixtureModule] });
    database = t.app.get(DatabaseService);
    fixtures = new PlatformFixtures(t, ownerDb);
    const call = apiCaller(t);
    kit = new SchoolKit(t, call);
    // Every call is a second later, so the order of what was changed last, and a write that did not happen, show.
    api = (...args) => {
      t.clock.advance(1000);
      return call(...args);
    };
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    await clearLoginState(ownerDb);
    adminToken = await superAdminToken(t, ownerDb, superAdmin.id);
    const societyId = await kit.society(adminToken);
    me = await fixtures.owner(societyId);
    const categoryId = (await kit.masters(adminToken, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    const institutionId = await kit.institution(me.token, categoryId);
    colleague = await fixtures.institutionAdmin(societyId, [institutionId]);
    otherOwner = await fixtures.owner(await kit.society(adminToken));
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('notes', () => {
    it('writes a note and answers it; the title is optional', async () => {
      const bare = await addNote();
      expect(bare).toMatchObject({ title: null, content: 'Buy chalk', isPinned: false });
      const titled = await addNote({ title: 'Staff room', content: 'Lock up', isPinned: true });
      expect(titled).toMatchObject({ title: 'Staff room', isPinned: true });
      expect(Date.parse(titled.createdAt)).not.toBeNaN();
    });

    it('lists pinned notes first, then the one changed last', async () => {
      const a = await addNote({ content: 'a' });
      const b = await addNote({ content: 'b' });
      const c = await addNote({ content: 'c', isPinned: true });
      expect((await noteList()).map((n) => n.id)).toEqual([c.id, b.id, a.id]);
      expect((await api('patch', `/v1/notes/${a.id}`, me.token, { content: 'a2' })).status).toBe(
        200,
      );
      expect((await noteList()).map((n) => n.id)).toEqual([c.id, a.id, b.id]);
      await api('patch', `/v1/notes/${c.id}`, me.token, { isPinned: false });
      await api('patch', `/v1/notes/${b.id}`, me.token, { isPinned: true });
      expect((await noteList()).map((n) => n.id)).toEqual([b.id, c.id, a.id]);
      const res = await api('get', '/v1/notes', me.token);
      expect(res.body.meta).toBeNull();
    });

    it('edits what is sent, takes a title away with null, and writes nothing for no change', async () => {
      const note = await addNote({ title: 'Staff room' });
      const edited = await api('patch', `/v1/notes/${note.id}`, me.token, { content: 'Lock up' });
      expect(edited.status).toBe(200);
      expect(edited.body.data).toMatchObject({ title: 'Staff room', content: 'Lock up' });
      const cleared = await api('patch', `/v1/notes/${note.id}`, me.token, { title: null });
      expect(cleared.body.data).toMatchObject({ title: null, content: 'Lock up' });
      const before = (await noteList())[0]!;
      const same = await api('patch', `/v1/notes/${note.id}`, me.token, { content: 'Lock up' });
      expect(same.status).toBe(200);
      expect(same.body.data.updatedAt).toBe(before.updatedAt);
      const empty = await api('patch', `/v1/notes/${note.id}`, me.token, {});
      expect(empty.body.data.updatedAt).toBe(before.updatedAt);
    });

    it('refuses what is not a note (400)', async () => {
      const cases: [object, Record<string, string>][] = [
        [{}, { content: 'REQUIRED' }],
        [{ content: '' }, { content: 'REQUIRED' }],
        [{ content: '   ' }, { content: 'REQUIRED' }],
        [{ content: 'x'.repeat(10_001) }, { content: 'TOO_LONG' }],
        [{ content: 'x', title: 'y'.repeat(256) }, { title: 'TOO_LONG' }],
        [{ content: 'x', isPinned: 'true' }, { isPinned: 'INVALID_TYPE' }],
      ];
      for (const [body, expected] of cases) {
        const res = await api('post', '/v1/notes', me.token, body);
        expect([res.status, fields(res)]).toEqual([400, expected]);
      }
      const note = await addNote();
      const bad = await api('patch', `/v1/notes/${note.id}`, me.token, { content: '' });
      expect([bad.status, fields(bad)]).toEqual([400, { content: 'REQUIRED' }]);
    });

    it('deletes a note for good, and a second delete is 404', async () => {
      const note = await addNote();
      const res = await api('delete', `/v1/notes/${note.id}`, me.token);
      expect([res.status, res.body.data]).toEqual([200, { id: note.id }]);
      expect(await noteList()).toEqual([]);
      expect((await api('delete', `/v1/notes/${note.id}`, me.token)).status).toBe(404);
      expect((await api('patch', `/v1/notes/${note.id}`, me.token, { content: 'x' })).status).toBe(
        404,
      );
    });

    it('keeps a note from everyone else: a colleague, the Owner of another Society and the Super Admin', async () => {
      const note = await addNote({ content: 'Private' });
      for (const other of [colleague, otherOwner]) {
        expect(await noteList(other)).toEqual([]);
        expect(
          (await api('patch', `/v1/notes/${note.id}`, other.token, { content: 'x' })).status,
        ).toBe(404);
        expect((await api('delete', `/v1/notes/${note.id}`, other.token)).status).toBe(404);
      }
      const admin = await api('get', '/v1/notes', adminToken);
      expect([admin.status, admin.body.data]).toEqual([200, []]);
      expect((await noteList()).map((n) => n.content)).toEqual(['Private']);
    });

    it('answers 404 for an ID that is not one', async () => {
      expect((await api('patch', '/v1/notes/nope', me.token, { content: 'x' })).status).toBe(404);
      expect((await api('delete', `/v1/notes/${randomUUID()}`, me.token)).status).toBe(404);
    });
  });

  describe('checklists', () => {
    it('writes a checklist with its items in order, and answers its progress', async () => {
      const checklist = await addChecklist();
      expect(checklist).toMatchObject({
        title: 'Open day',
        progress: { done: 0, total: 3, percent: 0 },
        status: 1,
      });
      expect(checklist.items?.map((i) => [i.position, i.text, i.isDone, i.doneAt])).toEqual([
        [1, 'Chairs', false, null],
        [2, 'Flowers', false, null],
        [3, 'Tables', false, null],
      ]);
    });

    it('lists cards with progress and no items, the one changed last first', async () => {
      const first = await addChecklist(['a', 'b']);
      const second = await addChecklist(['c']);
      let list = await checklistList();
      expect(list.map((c) => c.id)).toEqual([second.id, first.id]);
      expect(list[0]).not.toHaveProperty('items');
      await api('patch', `/v1/checklists/${first.id}/items/${first.items![0]!.id}`, me.token, {
        isDone: true,
      });
      list = await checklistList();
      expect(list.map((c) => [c.id, c.progress.percent, c.status])).toEqual([
        [first.id, 50, 1],
        [second.id, 0, 1],
      ]);
    });

    it('ticks and unticks an item, and is Completed only at 100%', async () => {
      const checklist = await addChecklist(['a', 'b', 'c']);
      const [a, b, c] = checklist.items!;
      const tick = (id: string, isDone: boolean) =>
        api('patch', `/v1/checklists/${checklist.id}/items/${id}`, me.token, { isDone });
      const one = await tick(a!.id, true);
      expect(one.status).toBe(200);
      const body = one.body.data as unknown as Checklist;
      expect(body.progress).toEqual({ done: 1, total: 3, percent: 33 });
      expect(body.items![0]!.doneAt).not.toBeNull();
      await tick(b!.id, true);
      const done = (await tick(c!.id, true)).body.data as unknown as Checklist;
      expect([done.progress.percent, done.status]).toEqual([100, 2]);
      const back = (await tick(b!.id, false)).body.data as unknown as Checklist;
      expect([back.progress.percent, back.status]).toEqual([67, 1]);
      expect(back.items![1]).toMatchObject({ isDone: false, doneAt: null });
    });

    it('rewords an item, and a request that changes nothing writes nothing', async () => {
      const checklist = await addChecklist(['a']);
      const item = checklist.items![0]!;
      const path = `/v1/checklists/${checklist.id}/items/${item.id}`;
      const reworded = await api('patch', path, me.token, { text: 'Chairs for 50' });
      expect((reworded.body.data as unknown as Checklist).items![0]!.text).toBe('Chairs for 50');
      const before = (await api('get', `/v1/checklists/${checklist.id}`, me.token)).body.data
        .updatedAt;
      for (const body of [{}, { text: 'Chairs for 50' }, { isDone: false }]) {
        const same = await api('patch', path, me.token, body);
        expect([same.status, same.body.data.updatedAt]).toEqual([200, before]);
      }
    });

    it('renames, adds an item at the end, and removes one', async () => {
      const checklist = await addChecklist(['a', 'b']);
      const renamed = await api('patch', `/v1/checklists/${checklist.id}`, me.token, {
        title: 'Sports day',
      });
      expect(renamed.body.data).toMatchObject({ title: 'Sports day' });
      const added = await api('post', `/v1/checklists/${checklist.id}/items`, me.token, {
        text: 'c',
      });
      expect(added.status).toBe(201);
      expect((added.body.data as unknown as Checklist).items!.map((i) => i.text)).toEqual([
        'a',
        'b',
        'c',
      ]);
      const removed = await api(
        'delete',
        `/v1/checklists/${checklist.id}/items/${checklist.items![0]!.id}`,
        me.token,
      );
      const after = removed.body.data as unknown as Checklist;
      expect([removed.status, after.items!.map((i) => i.text), after.progress.total]).toEqual([
        200,
        ['b', 'c'],
        2,
      ]);
      const again = await api('post', `/v1/checklists/${checklist.id}/items`, me.token, {
        text: 'd',
      });
      expect((again.body.data as unknown as Checklist).items!.map((i) => i.position)).toEqual([
        2, 3, 4,
      ]);
    });

    it('marks all done, keeps the time of an item already done, and answers a checklist with no items as In Progress', async () => {
      const checklist = await addChecklist(['a', 'b']);
      const first = await api(
        'patch',
        `/v1/checklists/${checklist.id}/items/${checklist.items![0]!.id}`,
        me.token,
        { isDone: true },
      );
      const tickedAt = (first.body.data as unknown as Checklist).items![0]!.doneAt;
      const all = await api('post', `/v1/checklists/${checklist.id}/mark-all-done`, me.token);
      const body = all.body.data as unknown as Checklist;
      expect([all.status, body.progress.percent, body.status]).toEqual([200, 100, 2]);
      expect(body.items![0]!.doneAt).toBe(tickedAt);
      expect(body.items![1]!.doneAt).not.toBeNull();
      for (const item of body.items!) {
        await api('delete', `/v1/checklists/${checklist.id}/items/${item.id}`, me.token);
      }
      const empty = (await api('get', `/v1/checklists/${checklist.id}`, me.token)).body
        .data as unknown as Checklist;
      expect([empty.progress, empty.status]).toEqual([{ done: 0, total: 0, percent: 0 }, 1]);
    });

    it('holds a checklist to 100 items (400 TOO_MANY)', async () => {
      const checklist = await addChecklist(Array.from({ length: 100 }, (_, i) => `item ${i}`));
      const res = await api('post', `/v1/checklists/${checklist.id}/items`, me.token, {
        text: 'one more',
      });
      expect([res.status, fields(res)]).toEqual([400, { text: 'TOO_MANY' }]);
    });

    it('refuses what is not a checklist (400)', async () => {
      const cases: [object, Record<string, string>][] = [
        [{ title: 'x' }, { items: 'REQUIRED' }],
        [{ title: 'x', items: [] }, { items: 'TOO_FEW' }],
        [{ title: '  ', items: ['a'] }, { title: 'REQUIRED' }],
        [{ title: 'x'.repeat(151), items: ['a'] }, { title: 'TOO_LONG' }],
        [{ title: 'x', items: 'a' }, { items: 'INVALID_TYPE' }],
        [{ title: 'x', items: ['a', ''] }, { items: 'TOO_SHORT' }],
        [{ title: 'x', items: Array.from({ length: 101 }, () => 'a') }, { items: 'TOO_MANY' }],
      ];
      for (const [body, expected] of cases) {
        const res = await api('post', '/v1/checklists', me.token, body);
        expect([res.status, fields(res)]).toEqual([400, expected]);
      }
    });

    it('refuses null for what can never be empty (400 INVALID_TYPE), and takes it only to clear a note title', async () => {
      const note = await addNote({ title: 'Staff room' });
      for (const body of [{ content: null }, { isPinned: null }]) {
        const res = await api('patch', `/v1/notes/${note.id}`, me.token, body);
        expect([res.status, fields(res)]).toEqual([
          400,
          { [Object.keys(body)[0]!]: 'INVALID_TYPE' },
        ]);
      }
      const checklist = await addChecklist(['a']);
      const path = `/v1/checklists/${checklist.id}/items/${checklist.items![0]!.id}`;
      for (const body of [{ isDone: null }, { text: null }]) {
        const res = await api('patch', path, me.token, body);
        expect([res.status, fields(res)]).toEqual([
          400,
          { [Object.keys(body)[0]!]: 'INVALID_TYPE' },
        ]);
      }
    });

    it('writes nothing when a rename keeps the title, and when everything is done already', async () => {
      const checklist = await addChecklist(['a', 'b']);
      const at = async () =>
        (await api('get', `/v1/checklists/${checklist.id}`, me.token)).body.data.updatedAt;
      const renamed = await api('patch', `/v1/checklists/${checklist.id}`, me.token, {
        title: checklist.title,
      });
      expect([renamed.status, renamed.body.data.updatedAt]).toEqual([200, checklist.updatedAt]);
      await api('post', `/v1/checklists/${checklist.id}/mark-all-done`, me.token);
      const before = await at();
      const again = await api('post', `/v1/checklists/${checklist.id}/mark-all-done`, me.token);
      expect([again.status, again.body.data.updatedAt]).toEqual([200, before]);
    });

    it('lets one of two adds at once take the last place of a checklist of 99', async () => {
      const checklist = await addChecklist(Array.from({ length: 99 }, (_, i) => `item ${i}`));
      const path = `/v1/checklists/${checklist.id}/items`;
      // Both adds start while the checklist's row is held, so they overlap; only the row lock makes them take turns.
      let pending: Promise<Awaited<ReturnType<typeof api>>[]> | undefined;
      await database.transaction({ personId: me.person, roleCode: 2 }, async (tx) => {
        await tx
          .selectFrom('checklists')
          .select('id')
          .where('id', '=', checklist.id)
          .forUpdate()
          .execute();
        pending = Promise.all([
          api('post', path, me.token, { text: 'first' }),
          api('post', path, me.token, { text: 'second' }),
        ]);
        await new Promise((resolve) => setTimeout(resolve, 500));
      });
      const results = await pending!;
      expect(results.map((r) => r.status).toSorted()).toEqual([201, 400]);
      const refused = results.find((r) => r.status === 400)!;
      expect(fields(refused)).toEqual({ text: 'TOO_MANY' });
      const items = (
        (await api('get', `/v1/checklists/${checklist.id}`, me.token)).body
          .data as unknown as Checklist
      ).items!;
      expect(items).toHaveLength(100);
      expect(new Set(items.map((i) => i.position)).size).toBe(100);
    });

    it('deletes a checklist and its items for good, and a second delete is 404', async () => {
      const checklist = await addChecklist();
      const res = await api('delete', `/v1/checklists/${checklist.id}`, me.token);
      expect([res.status, res.body.data]).toEqual([200, { id: checklist.id }]);
      expect(await checklistList()).toEqual([]);
      const left = await database.transaction({ personId: me.person, roleCode: 2 }, (tx) =>
        tx.selectFrom('checklist_items').selectAll().execute(),
      );
      expect(left).toEqual([]);
      expect((await api('delete', `/v1/checklists/${checklist.id}`, me.token)).status).toBe(404);
      expect((await api('get', `/v1/checklists/${checklist.id}`, me.token)).status).toBe(404);
    });

    it('keeps a checklist and its items from everyone else (404), the Super Admin included', async () => {
      const checklist = await addChecklist();
      const item = checklist.items![0]!;
      const base = `/v1/checklists/${checklist.id}`;
      for (const other of [colleague, otherOwner]) {
        expect(await checklistList(other)).toEqual([]);
        for (const [method, path, body] of [
          ['get', base],
          ['patch', base, { title: 'x' }],
          ['delete', base],
          ['post', `${base}/items`, { text: 'x' }],
          ['patch', `${base}/items/${item.id}`, { isDone: true }],
          ['delete', `${base}/items/${item.id}`],
          ['post', `${base}/mark-all-done`],
        ] as const) {
          const res = await api(method, path, other.token, body);
          expect([method, path, res.status]).toEqual([method, path, 404]);
        }
      }
      const admin = await api('get', '/v1/checklists', adminToken);
      expect([admin.status, admin.body.data]).toEqual([200, []]);
      expect((await api('get', base, me.token)).body.data).toMatchObject({
        progress: { done: 0, total: 3 },
      });
    });

    it('answers 404 for an item of another checklist of the same person', async () => {
      const one = await addChecklist(['a']);
      const two = await addChecklist(['b']);
      const res = await api(
        'patch',
        `/v1/checklists/${one.id}/items/${two.items![0]!.id}`,
        me.token,
        { isDone: true },
      );
      expect(res.status).toBe(404);
      const gone = await api(
        'delete',
        `/v1/checklists/${one.id}/items/${two.items![0]!.id}`,
        me.token,
      );
      expect(gone.status).toBe(404);
    });

    it('lets two ticks and an added item at once all land', async () => {
      const checklist = await addChecklist(['a', 'b']);
      const [a, b] = checklist.items!;
      const base = `/v1/checklists/${checklist.id}`;
      const results = await Promise.all([
        api('patch', `${base}/items/${a!.id}`, me.token, { isDone: true }),
        api('patch', `${base}/items/${b!.id}`, me.token, { isDone: true }),
        api('post', `${base}/items`, me.token, { text: 'c' }),
      ]);
      expect(results.map((r) => r.status).toSorted()).toEqual([200, 200, 201]);
      const after = (await api('get', base, me.token)).body.data as unknown as Checklist;
      expect([after.progress.done, after.progress.total]).toEqual([2, 3]);
    });
  });

  describe('in the database', () => {
    it('shows a person only their own rows, and an item only through its checklist', async () => {
      await addNote();
      const checklist = await addChecklist();
      const read = (personId: string) =>
        database.transaction({ personId, roleCode: 2 }, async (tx) => ({
          notes: (await tx.selectFrom('personal_notes').select('id').execute()).length,
          checklists: (await tx.selectFrom('checklists').select('id').execute()).length,
          items: (await tx.selectFrom('checklist_items').select('id').execute()).length,
        }));
      expect(await read(me.person)).toEqual({ notes: 1, checklists: 1, items: 3 });
      expect(await read(colleague.person)).toEqual({ notes: 0, checklists: 0, items: 0 });
      expect(await read(randomUUID())).toEqual({ notes: 0, checklists: 0, items: 0 });
      // Nobody can put an item into, or move a note to, another person's.
      await expect(
        database.transaction({ personId: colleague.person, roleCode: 2 }, (tx) =>
          tx
            .insertInto('checklist_items')
            .values({
              id: randomUUID(),
              checklist_id: checklist.id,
              position: 9,
              item_text: 'planted',
            })
            .execute(),
        ),
      ).rejects.toThrow();
      await expect(
        database.transaction({ personId: colleague.person, roleCode: 2 }, (tx) =>
          tx
            .insertInto('personal_notes')
            .values({ id: randomUUID(), user_id: me.person, content: 'planted' })
            .execute(),
        ),
      ).rejects.toThrow();
    });
  });
});
