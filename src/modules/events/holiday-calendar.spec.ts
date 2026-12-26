import type { Tx } from '../../platform/database/index.js';
import type { ClassDirectory } from '../academic-setup/index.js';
import type { EventRepository, EventRow } from './event.repository.js';
import { HolidayCalendar } from './holiday-calendar.js';

const holiday = (id: string, title: string, start = '2026-11-17', end = start) =>
  ({ id, title, start_date: start, end_date: end }) as EventRow;

function build(holidays: EventRow[], limits: Record<string, string[]> = {}) {
  const events = {
    holidaysForStudentsBetween: vi
      .fn<EventRepository['holidaysForStudentsBetween']>()
      .mockResolvedValue(holidays),
    classesOf: vi
      .fn<EventRepository['classesOf']>()
      .mockResolvedValue(new Map(Object.entries(limits))),
  };
  const madeFrom = new Map([
    ['class-8a', 'pre-8'],
    ['class-8b', 'pre-8'],
    ['class-12', 'pre-12'],
  ]);
  const classes = {
    predefinedOf: vi
      .fn<ClassDirectory['predefinedOf']>()
      .mockImplementation((_tx, ids) =>
        Promise.resolve(new Map([...madeFrom].filter(([classId]) => ids.includes(classId)))),
      ),
  };
  return {
    calendar: new HolidayCalendar(
      events as unknown as EventRepository,
      classes as unknown as ClassDirectory,
    ),
    events,
    classes,
  };
}

const tx = {} as Tx;

describe('HolidayCalendar.forClass', () => {
  it('is a school day when no holiday covers the date', async () => {
    const { calendar, events } = build([]);
    expect(await calendar.forClass(tx, 'inst-1', 'class-8a', '2026-11-17')).toBeUndefined();
    expect(events.holidaysForStudentsBetween).toHaveBeenCalledWith(
      tx,
      'inst-1',
      '2026-11-17',
      '2026-11-17',
    );
    expect(events.classesOf).not.toHaveBeenCalled();
  });

  it('is a holiday for every class when the holiday names none', async () => {
    const { calendar } = build([holiday('e1', 'Diwali')]);
    expect(await calendar.forClass(tx, 'inst-1', 'class-8a', '2026-11-17')).toEqual({
      eventId: 'e1',
      title: 'Diwali',
    });
  });

  it('is a holiday for the classes made from the predefined classes it names, and for no other', async () => {
    const { calendar } = build([holiday('e1', 'Up to 8th')], { e1: ['pre-8'] });
    expect(await calendar.forClass(tx, 'inst-1', 'class-8b', '2026-11-17')).toEqual({
      eventId: 'e1',
      title: 'Up to 8th',
    });
    expect(await calendar.forClass(tx, 'inst-1', 'class-12', '2026-11-17')).toBeUndefined();
  });

  it('takes the earliest holiday that covers the class', async () => {
    const { calendar } = build([holiday('e1', 'Up to 8th'), holiday('e2', 'For all')], {
      e1: ['pre-8'],
    });
    expect(await calendar.forClass(tx, 'inst-1', 'class-12', '2026-11-17')).toEqual({
      eventId: 'e2',
      title: 'For all',
    });
    expect(await calendar.forClass(tx, 'inst-1', 'class-8a', '2026-11-17')).toEqual({
      eventId: 'e1',
      title: 'Up to 8th',
    });
  });
});

describe('HolidayCalendar.between', () => {
  it('names the holiday of each day it covers inside the span, cut to the span', async () => {
    const { calendar, events } = build([
      holiday('h1', 'Diwali', '2026-10-30', '2026-11-03'),
      holiday('h2', 'Founders Day', '2026-11-17'),
    ]);
    const days = await calendar.between(tx, 'inst-1', 'class-8a', '2026-11-01', '2026-11-30');
    expect([...days]).toEqual([
      ['2026-11-01', 'Diwali'],
      ['2026-11-02', 'Diwali'],
      ['2026-11-03', 'Diwali'],
      ['2026-11-17', 'Founders Day'],
    ]);
    expect(events.holidaysForStudentsBetween).toHaveBeenCalledWith(
      tx,
      'inst-1',
      '2026-11-01',
      '2026-11-30',
    );
  });

  it('keeps the earliest holiday of a day, and leaves out one limited to other classes', async () => {
    const { calendar } = build(
      [
        holiday('h1', 'Up to 8th', '2026-11-17'),
        holiday('h2', 'Also', '2026-11-17'),
        holiday('h3', 'Twelfth only', '2026-11-18'),
      ],
      { h1: ['pre-8'], h3: ['pre-12'] },
    );
    const days = await calendar.between(tx, 'inst-1', 'class-8a', '2026-11-01', '2026-11-30');
    expect([...days]).toEqual([['2026-11-17', 'Up to 8th']]);
  });

  it('asks nothing of the classes when there is no holiday', async () => {
    const { calendar, events } = build([]);
    expect(
      (await calendar.between(tx, 'inst-1', 'class-8a', '2026-11-01', '2026-11-30')).size,
    ).toBe(0);
    expect(events.classesOf).not.toHaveBeenCalled();
  });
});

const place = (classId: string, startDate: string, endDate: string | null = null) => ({
  classId,
  startDate,
  endDate,
});

describe('HolidayCalendar.forPlaces', () => {
  const events = [
    holiday('all', 'For all', '2026-11-17'),
    holiday('eighth', 'Up to 8th', '2026-11-20', '2026-11-22'),
  ];
  const limits = new Map([['eighth', ['pre-8']]]);
  const shown = async (...places: ReturnType<typeof place>[]) => {
    const { calendar } = build([]);
    return (await calendar.forPlaces(tx, events, limits, places)).map((event) => event.id);
  };

  it('keeps a limited holiday for a child in one of its classes, and no other child', async () => {
    expect(await shown(place('class-8a', '2026-06-01'))).toEqual(['all', 'eighth']);
    expect(await shown(place('class-12', '2026-06-01'))).toEqual(['all']);
    expect(await shown()).toEqual(['all']);
  });

  it('reads the classes once, however many holidays are limited', async () => {
    const { calendar, classes } = build([]);
    const many = ['a', 'b', 'c'].map((id) => holiday(id, id, '2026-11-20'));
    await calendar.forPlaces(tx, many, new Map(many.map((h) => [h.id, ['pre-8']])), [
      place('class-8a', '2026-06-01', '2026-10-31'),
      place('class-8a', '2026-11-01'),
    ]);
    expect(classes.predefinedOf).toHaveBeenCalledTimes(1);
    expect(classes.predefinedOf).toHaveBeenCalledWith(tx, ['class-8a']);
  });

  it('counts a class the child sits in on any of the holiday’s days, both ends included', async () => {
    expect(await shown(place('class-8a', '2026-06-01', '2026-11-20'))).toEqual(['all', 'eighth']);
    expect(await shown(place('class-8a', '2026-11-22'))).toEqual(['all', 'eighth']);
    expect(await shown(place('class-8a', '2026-06-01', '2026-11-19'))).toEqual(['all']);
    expect(await shown(place('class-8a', '2026-11-23'))).toEqual(['all']);
  });
});
