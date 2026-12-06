import {
  discountRoom,
  figuresOf,
  instalmentStatus,
  linesFor,
  planEdited,
  planInstalments,
  repaid,
  splitEqually,
} from './fee-account.rules.js';

const categories = [
  { id: 'tuition', amount: 3_000_000n, discount: 200_000n },
  { id: 'transport', amount: 1_200_000n, discount: 0n },
];

describe('splitEqually', () => {
  it('splits evenly', () => {
    expect(splitEqually(900n, 3)).toEqual([300n, 300n, 300n]);
  });

  it('puts the odd paise in the last instalment, so the parts add up', () => {
    const parts = splitEqually(10_000n, 3);
    expect(parts).toEqual([3333n, 3333n, 3334n]);
    expect(parts.reduce((sum, part) => sum + part, 0n)).toBe(10_000n);
  });

  it('gives one instalment the whole, and a zero total zeros', () => {
    expect(splitEqually(4200n, 1)).toEqual([4200n]);
    expect(splitEqually(0n, 4)).toEqual([0n, 0n, 0n, 0n]);
  });

  it('gives the last instalment all of a total smaller than the count', () => {
    expect(splitEqually(2n, 3)).toEqual([0n, 0n, 2n]);
  });
});

describe('linesFor', () => {
  it('makes a line per category with its own discount', () => {
    expect(linesFor(categories)).toEqual([
      { categoryId: 'tuition', base: 3_000_000n, structureDiscount: 200_000n, studentDiscount: 0n },
      { categoryId: 'transport', base: 1_200_000n, structureDiscount: 0n, studentDiscount: 0n },
    ]);
  });

  it('keeps a student’s own discount, up to what the category still costs', () => {
    const lines = linesFor(
      categories,
      new Map([
        ['tuition', 500_000n],
        ['transport', 9_999_999n],
      ]),
    );
    expect(lines.map((line) => line.studentDiscount)).toEqual([500_000n, 1_200_000n]);
  });
});

describe('figuresOf', () => {
  const lines = linesFor(categories, new Map([['tuition', 100_000n]]));

  it('works the base, the discounts and the total (PRD 8.5)', () => {
    expect(figuresOf(lines, 500_000n)).toEqual({
      base: 4_200_000n,
      categoryDiscount: 300_000n,
      concession: 500_000n,
      total: 3_400_000n,
    });
  });

  it('takes no concession when none is wanted', () => {
    expect(figuresOf(lines, 0n)).toMatchObject({ concession: 0n, total: 3_900_000n });
  });

  it('trims a concession to what is left to pay, never below zero', () => {
    expect(figuresOf(lines, 99_000_000n)).toMatchObject({ concession: 3_900_000n, total: 0n });
  });
});

const plan = [
  { instalmentNo: 1, dueDate: '2026-06-15' },
  { instalmentNo: 2, dueDate: '2026-09-15' },
  { instalmentNo: 3, dueDate: '2026-12-15' },
];

describe('planInstalments', () => {
  it('splits the total equally with the odd paise in the last, none paid', () => {
    expect(planInstalments(10_000n, 0n, plan, undefined)).toEqual([
      {
        instalmentNo: 1,
        dueDate: '2026-06-15',
        amountDue: 3333n,
        amountPaid: 0n,
        overridden: false,
      },
      {
        instalmentNo: 2,
        dueDate: '2026-09-15',
        amountDue: 3333n,
        amountPaid: 0n,
        overridden: false,
      },
      {
        instalmentNo: 3,
        dueDate: '2026-12-15',
        amountDue: 3334n,
        amountPaid: 0n,
        overridden: false,
      },
    ]);
  });

  it('fills what is paid into the oldest instalment first', () => {
    const planned = planInstalments(9000n, 4000n, plan, undefined);
    expect(planned.map((entry) => entry.amountPaid)).toEqual([3000n, 1000n, 0n]);
  });

  it('keeps the amounts an admin set while the count is the same, and shares the rest', () => {
    const held = [
      { instalmentNo: 1, amountDue: 6000n, overridden: true },
      { instalmentNo: 2, amountDue: 1500n, overridden: false },
      { instalmentNo: 3, amountDue: 1500n, overridden: false },
    ];
    const planned = planInstalments(10_000n, 0n, plan, held);
    expect(planned.map((entry) => [entry.amountDue, entry.overridden])).toEqual([
      [6000n, true],
      [2000n, false],
      [2000n, false],
    ]);
  });

  it('keeps every amount an admin set when they still add up to the total', () => {
    const held = [
      { instalmentNo: 1, amountDue: 5000n, overridden: true },
      { instalmentNo: 2, amountDue: 3000n, overridden: true },
      { instalmentNo: 3, amountDue: 2000n, overridden: true },
    ];
    expect(planInstalments(10_000n, 0n, plan, held).map((entry) => entry.amountDue)).toEqual([
      5000n,
      3000n,
      2000n,
    ]);
  });

  it('splits all equally again when the amounts set no longer fit the total', () => {
    const held = [
      { instalmentNo: 1, amountDue: 9000n, overridden: true },
      { instalmentNo: 2, amountDue: 500n, overridden: false },
      { instalmentNo: 3, amountDue: 500n, overridden: false },
    ];
    const planned = planInstalments(6000n, 0n, plan, held);
    expect(planned.map((entry) => [entry.amountDue, entry.overridden])).toEqual([
      [2000n, false],
      [2000n, false],
      [2000n, false],
    ]);
  });

  it('splits all equally again when every instalment was set and they no longer add up', () => {
    const held = [
      { instalmentNo: 1, amountDue: 5000n, overridden: true },
      { instalmentNo: 2, amountDue: 3000n, overridden: true },
      { instalmentNo: 3, amountDue: 2000n, overridden: true },
    ];
    const planned = planInstalments(9000n, 0n, plan, held);
    expect(planned.map((entry) => entry.amountDue)).toEqual([3000n, 3000n, 3000n]);
  });

  it('drops the amounts an admin set when the count changes', () => {
    const held = [
      { instalmentNo: 1, amountDue: 9000n, overridden: true },
      { instalmentNo: 2, amountDue: 1000n, overridden: false },
    ];
    const planned = planInstalments(9000n, 0n, plan, held);
    expect(planned.map((entry) => [entry.amountDue, entry.overridden])).toEqual([
      [3000n, false],
      [3000n, false],
      [3000n, false],
    ]);
  });

  it('adds up to the total whatever the amounts', () => {
    for (const total of [0n, 1n, 2n, 99n, 10_001n, 123_456_789n]) {
      for (let count = 1; count <= 12; count++) {
        const shape = Array.from({ length: count }, (_, index) => ({
          instalmentNo: index + 1,
          dueDate: `2026-06-${String(index + 10)}`,
        }));
        const sum = planInstalments(total, 0n, shape, undefined).reduce(
          (all, entry) => all + entry.amountDue,
          0n,
        );
        expect(sum).toBe(total);
      }
    }
  });
});

describe('instalmentStatus', () => {
  it.each([
    // [due date, due, paid, today, status]
    ['2026-06-15', 1000n, 1000n, '2026-06-01', 'paid'],
    ['2026-06-15', 1000n, 1000n, '2026-07-01', 'paid'],
    ['2026-06-15', 0n, 0n, '2026-06-01', 'paid'],
    ['2026-06-15', 1000n, 0n, '2026-06-16', 'overdue'],
    ['2026-06-15', 1000n, 400n, '2026-06-16', 'overdue'],
    ['2026-06-15', 1000n, 400n, '2026-06-15', 'partially_paid'],
    ['2026-06-15', 1000n, 400n, '2026-06-01', 'partially_paid'],
    ['2026-06-15', 1000n, 0n, '2026-06-15', 'due'],
    ['2026-06-15', 1000n, 0n, '2026-06-12', 'due'],
    ['2026-06-15', 1000n, 0n, '2026-06-11', 'upcoming'],
    ['2026-06-15', 1000n, 0n, '2026-01-01', 'upcoming'],
  ] as const)('%s due %s paid %s on %s is %s', (dueDate, due, paid, today, status) => {
    expect(instalmentStatus(dueDate, due, paid, today)).toBe(status);
  });
});

describe('planEdited', () => {
  const dates = [
    { instalmentNo: 1, dueDate: '2026-06-15' },
    { instalmentNo: 2, dueDate: '2026-09-15' },
    { instalmentNo: 3, dueDate: '2026-12-15' },
  ];

  it('takes the amounts given, marks only the ones that differ from the equal split as set, and adds up', () => {
    const planned = planEdited(
      9000n,
      0n,
      dates,
      new Map([
        [1, 3000n],
        [2, 1000n],
        [3, 5000n],
      ]),
    );
    expect(planned.map((entry) => [entry.amountDue, entry.overridden])).toEqual([
      [3000n, false],
      [1000n, true],
      [5000n, true],
    ]);
  });

  it('fills what is paid into the oldest instalment first, by the amounts given', () => {
    const planned = planEdited(
      9000n,
      4000n,
      dates,
      new Map([
        [1, 1000n],
        [2, 1000n],
        [3, 7000n],
      ]),
    );
    expect(planned.map((entry) => entry.amountPaid)).toEqual([1000n, 1000n, 2000n]);
  });
});

describe('discountRoom', () => {
  const lines = linesFor(categories, new Map([['transport', 100_000n]]));

  it('is what the category still costs after its own discount, when the account has more than that left', () => {
    // Tuition costs 28,000.00 after its own 2,000.00 off; nothing else takes it down.
    expect(discountRoom(lines, 'tuition', 0n)).toBe(2_800_000n);
  });

  it('is what the account has left to pay when that is less, after the other discounts and the concession', () => {
    // 42,000.00 less 2,000.00 and the student's 1,000.00 on Transport leaves 39,000.00; a 38,000.00 concession
    // leaves 1,000.00 for any further discount.
    expect(discountRoom(lines, 'tuition', 3_800_000n)).toBe(100_000n);
  });

  it('does not count the discount being replaced', () => {
    expect(discountRoom(lines, 'transport', 0n)).toBe(1_200_000n);
  });

  it('is nothing for an account with nothing left, and undefined for a category it has no line for', () => {
    expect(discountRoom(lines, 'tuition', 3_900_000n)).toBe(0n);
    expect(discountRoom(lines, 'books', 0n)).toBeUndefined();
  });
});

describe('repaid', () => {
  const held = [
    { instalmentNo: 1, dueDate: '2026-06-15', amountDue: 3000n, overridden: false },
    { instalmentNo: 2, dueDate: '2026-09-15', amountDue: 1000n, overridden: true },
    { instalmentNo: 3, dueDate: '2026-12-15', amountDue: 5000n, overridden: true },
  ];

  it('fills what was paid into the oldest instalment first, and leaves what is due as it was', () => {
    expect(repaid(held, 4500n)).toEqual([
      {
        instalmentNo: 1,
        dueDate: '2026-06-15',
        amountDue: 3000n,
        amountPaid: 3000n,
        overridden: false,
      },
      {
        instalmentNo: 2,
        dueDate: '2026-09-15',
        amountDue: 1000n,
        amountPaid: 1000n,
        overridden: true,
      },
      {
        instalmentNo: 3,
        dueDate: '2026-12-15',
        amountDue: 5000n,
        amountPaid: 500n,
        overridden: true,
      },
    ]);
  });

  it('empties every instalment for nothing paid, and fills every one for everything', () => {
    expect(repaid(held, 0n).map((entry) => entry.amountPaid)).toEqual([0n, 0n, 0n]);
    expect(repaid(held, 9000n).map((entry) => entry.amountPaid)).toEqual([3000n, 1000n, 5000n]);
  });

  it('fills again from the oldest when a payment is taken off', () => {
    const before = repaid(held, 4500n).map((entry) => entry.amountPaid);
    const after = repaid(held, 4500n - 2000n).map((entry) => entry.amountPaid);
    expect(before).toEqual([3000n, 1000n, 500n]);
    expect(after).toEqual([2500n, 0n, 0n]);
  });
});
