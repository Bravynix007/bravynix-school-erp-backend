import { sharePercentage, weekAttendanceCard, weekCardStart } from './attendance-week.rules.js';

describe('sharePercentage', () => {
  it('is the share attended to two decimals, and nothing for an empty roster', () => {
    expect(sharePercentage(190, 200)).toBe(95);
    expect(sharePercentage(1, 3)).toBe(33.33);
    expect(sharePercentage(0, 0)).toBeNull();
    expect(sharePercentage(0, 50)).toBe(0);
  });
});

describe('weekCardStart', () => {
  it('is thirteen days before today: the week before, and this one', () => {
    expect(weekCardStart('2026-11-17')).toBe('2026-11-04');
    expect(weekCardStart('2026-03-05')).toBe('2026-02-20');
  });
});

describe('weekAttendanceCard', () => {
  const today = '2026-11-17';

  it('lists the seven days ending today, earliest first, with no share for a day without a register', () => {
    const card = weekAttendanceCard([{ date: '2026-11-16', roster: 100, attended: 96.5 }], today);
    expect(card.days.map((day) => day.date)).toEqual([
      '2026-11-11',
      '2026-11-12',
      '2026-11-13',
      '2026-11-14',
      '2026-11-15',
      '2026-11-16',
      '2026-11-17',
    ]);
    expect(card.days.find((day) => day.date === '2026-11-16')?.percentage).toBe(96.5);
    expect(card.days.filter((day) => day.percentage === null)).toHaveLength(6);
  });

  it('weighs the week by students, not by days, and the week before the same way', () => {
    const card = weekAttendanceCard(
      [
        { date: '2026-11-05', roster: 100, attended: 80 },
        { date: '2026-11-06', roster: 300, attended: 270 },
        { date: '2026-11-16', roster: 100, attended: 90 },
        { date: '2026-11-17', roster: 300, attended: 290 },
      ],
      today,
    );
    expect(card.weekPercentage).toBe(95);
    expect(card.previousWeekPercentage).toBe(87.5);
  });

  it('has no share for a week with no register, and keeps the days of a week that had one', () => {
    const empty = weekAttendanceCard([], today);
    expect(empty.weekPercentage).toBeNull();
    expect(empty.previousWeekPercentage).toBeNull();
    expect(empty.days.every((day) => day.percentage === null)).toBe(true);
    const onlyBefore = weekAttendanceCard([{ date: '2026-11-05', roster: 10, attended: 9 }], today);
    expect(onlyBefore.weekPercentage).toBeNull();
    expect(onlyBefore.previousWeekPercentage).toBe(90);
  });

  it('leaves out days beyond the fortnight', () => {
    const card = weekAttendanceCard(
      [
        { date: '2026-11-03', roster: 100, attended: 10 },
        { date: '2026-11-18', roster: 100, attended: 10 },
      ],
      today,
    );
    expect(card.weekPercentage).toBeNull();
    expect(card.previousWeekPercentage).toBeNull();
  });
});
