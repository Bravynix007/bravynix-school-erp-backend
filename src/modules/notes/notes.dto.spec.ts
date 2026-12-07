import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AddChecklistItemDto,
  CreateChecklistDto,
  RenameChecklistDto,
  UpdateChecklistItemDto,
} from './checklist.dto.js';
import { CreateNoteDto, UpdateNoteDto } from './note.dto.js';

type Ctor<T extends object> = new () => T;
const check = async <T extends object>(type: Ctor<T>, value: object) =>
  (await validate(plainToInstance(type, value))).map((e) => e.property).toSorted();

describe('note DTOs', () => {
  it('wants content, and takes a title, a pin or neither', async () => {
    expect(await check(CreateNoteDto, { content: 'Buy chalk' })).toEqual([]);
    expect(
      await check(CreateNoteDto, { title: 'To do', content: 'Buy chalk', isPinned: true }),
    ).toEqual([]);
    expect(await check(CreateNoteDto, { title: null, content: 'x' })).toEqual([]);
    expect(await check(CreateNoteDto, {})).toEqual(['content']);
  });

  it('keeps the title to 255 characters and the content to 10,000, and refuses blank text', async () => {
    expect(
      await check(CreateNoteDto, { title: 'x'.repeat(255), content: 'y'.repeat(10_000) }),
    ).toEqual([]);
    expect(await check(CreateNoteDto, { title: 'x'.repeat(256), content: 'y' })).toEqual(['title']);
    expect(await check(CreateNoteDto, { content: 'y'.repeat(10_001) })).toEqual(['content']);
    expect(await check(CreateNoteDto, { title: '  ', content: '   ' })).toEqual([
      'content',
      'title',
    ]);
  });

  it('does not turn a string into a flag', async () => {
    expect(await check(CreateNoteDto, { content: 'x', isPinned: 'true' })).toEqual(['isPinned']);
    expect(await check(UpdateNoteDto, { isPinned: 1 })).toEqual(['isPinned']);
  });

  it('takes any part of an edit, a null title included, and refuses an empty content', async () => {
    expect(await check(UpdateNoteDto, {})).toEqual([]);
    expect(await check(UpdateNoteDto, { title: null })).toEqual([]);
    expect(await check(UpdateNoteDto, { content: '' })).toEqual(['content']);
    expect(await check(UpdateNoteDto, { content: null })).toEqual(['content']);
    expect(await check(UpdateNoteDto, { isPinned: null })).toEqual(['isPinned']);
  });
});

describe('checklist DTOs', () => {
  const good = { title: 'Open day', items: ['Chairs', 'Flowers'] };

  it('wants a title and one to 100 items of 1 to 500 characters', async () => {
    expect(await check(CreateChecklistDto, good)).toEqual([]);
    expect(await check(CreateChecklistDto, { ...good, items: [] })).toEqual(['items']);
    expect(await check(CreateChecklistDto, { title: 'x' })).toEqual(['items']);
    expect(
      await check(CreateChecklistDto, {
        ...good,
        items: Array.from({ length: 100 }, () => 'x'),
      }),
    ).toEqual([]);
    expect(
      await check(CreateChecklistDto, {
        ...good,
        items: Array.from({ length: 101 }, () => 'x'),
      }),
    ).toEqual(['items']);
    expect(await check(CreateChecklistDto, { ...good, items: ['x'.repeat(501)] })).toEqual([
      'items',
    ]);
    expect(await check(CreateChecklistDto, { ...good, items: ['ok', '   '] })).toEqual(['items']);
    expect(await check(CreateChecklistDto, { ...good, items: 'Chairs' })).toEqual(['items']);
  });

  it('keeps the title to 150 characters and refuses a blank one', async () => {
    expect(await check(CreateChecklistDto, { ...good, title: 'x'.repeat(150) })).toEqual([]);
    expect(await check(CreateChecklistDto, { ...good, title: 'x'.repeat(151) })).toEqual(['title']);
    expect(await check(RenameChecklistDto, { title: '  ' })).toEqual(['title']);
    expect(await check(RenameChecklistDto, {})).toEqual(['title']);
  });

  it('takes the text of one item, and a tick or a new text of an item', async () => {
    expect(await check(AddChecklistItemDto, { text: 'Tables' })).toEqual([]);
    expect(await check(AddChecklistItemDto, { text: '' })).toEqual(['text']);
    expect(await check(UpdateChecklistItemDto, { isDone: true })).toEqual([]);
    expect(await check(UpdateChecklistItemDto, { text: 'Tables', isDone: false })).toEqual([]);
    expect(await check(UpdateChecklistItemDto, { isDone: 'yes' })).toEqual(['isDone']);
    expect(await check(UpdateChecklistItemDto, { text: '  ' })).toEqual(['text']);
    expect(await check(UpdateChecklistItemDto, { isDone: null })).toEqual(['isDone']);
    expect(await check(UpdateChecklistItemDto, { text: null })).toEqual(['text']);
  });
});
