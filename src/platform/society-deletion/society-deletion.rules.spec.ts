import { childrenFirst, deletionDueAt, isNameConfirmed } from './society-deletion.rules.js';

describe('deletionDueAt', () => {
  it.each([
    // The day is India's: 6:29 PM UTC on 1 June is still 1 June there, a minute later it is 2 June.
    ['2026-06-01T18:29:00Z', '2026-06-30T21:00:00.000Z'],
    ['2026-06-01T18:30:00Z', '2026-07-01T21:00:00.000Z'],
    ['2026-12-15T04:00:00Z', '2027-01-13T21:00:00.000Z'],
  ])('is 2:30 AM IST on the 30th day after %s', (now, due) => {
    expect(deletionDueAt(new Date(now)).toISOString()).toBe(due);
  });
});

describe('isNameConfirmed', () => {
  it('takes the name whatever its case and the space around it', () => {
    expect(isNameConfirmed('  sunrise TRUST ', 'Sunrise Trust')).toBe(true);
    expect(isNameConfirmed('Sunrise Trust', ' Sunrise Trust ')).toBe(true);
  });

  it.each(['Sunrise', 'Sunrise  Trust', ''])('refuses %j', (typed) => {
    expect(isNameConfirmed(typed, 'Sunrise Trust')).toBe(false);
  });
});

describe('childrenFirst', () => {
  const references = [
    { child: 'sections', parent: 'classes' },
    { child: 'students', parent: 'sections' },
    { child: 'students', parent: 'classes' },
    { child: 'classes', parent: 'classes' },
    { child: 'classes', parent: 'societies' },
    { child: 'audit_logs', parent: 'students' },
  ];

  it('puts every table before the ones its rows point at, counting only the tables asked for', () => {
    expect(childrenFirst(['classes', 'sections', 'students'], references)).toEqual([
      'students',
      'sections',
      'classes',
    ]);
  });

  it('keeps tables with no references in name order', () => {
    expect(childrenFirst(['b', 'a'], [])).toEqual(['a', 'b']);
  });

  it('refuses references that go round in a circle', () => {
    expect(() =>
      childrenFirst(
        ['a', 'b'],
        [
          { child: 'a', parent: 'b' },
          { child: 'b', parent: 'a' },
        ],
      ),
    ).toThrow(/circle/);
  });
});
