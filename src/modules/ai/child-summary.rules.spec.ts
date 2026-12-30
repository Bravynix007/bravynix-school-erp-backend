import type { ChildFacts } from './child-facts.js';
import {
  daysBetween,
  scrub,
  renderSummary,
  SUGGESTED_QUESTIONS,
  suggestionsOf,
  weekdayOf,
} from './child-summary.rules.js';

const TODAY = '2026-11-17';

const empty = (): ChildFacts => ({
  today: TODAY,
  className: null,
  attendance: null,
  results: null,
  upcomingExams: null,
  homework: null,
  fees: null,
  timetable: null,
  events: null,
  stars: null,
});

const full = (): ChildFacts => ({
  today: TODAY,
  className: '7th',
  attendance: {
    todayStatus: 'half_day',
    month: '2026-11',
    monthPercentage: 91.5,
    yearPercentage: 94,
    absentDaysThisMonth: 1,
  },
  results: [
    {
      exam: 'Unit Test 1',
      obtained: 80,
      max: 100,
      percentage: 80,
      grade: 'A',
      passed: true,
      subjects: [
        { subject: 'Mathematics', obtained: 45, max: 50, absent: false },
        { subject: 'Science', obtained: null, max: 50, absent: true },
      ],
    },
  ],
  upcomingExams: [{ name: 'Unit Test 2', startDate: '2026-11-20', endDate: '2026-11-24' }],
  homework: [
    { date: '2026-11-17', subject: 'Mathematics', description: 'Exercise 4.2, questions 1 to 5' },
  ],
  fees: {
    billed: true,
    totalPayable: '42000.00',
    paid: '10000.00',
    balance: '32000.00',
    instalments: [
      { no: 1, dueDate: '2026-10-10', amountDue: '10000.00', status: 'paid' },
      { no: 2, dueDate: '2026-12-15', amountDue: '32000.00', status: 'upcoming' },
    ],
  },
  timetable: [
    { dayOfWeek: 2, periods: [{ start: '08:30', end: '09:10', subject: 'Mathematics' }] },
  ],
  events: [{ title: 'Annual Day', startDate: '2026-11-25', endDate: '2026-11-25', holiday: false }],
  stars: {
    total: 2,
    silver: 1,
    gold: 1,
    platinum: 0,
    recent: [{ tier: 2, date: '2026-11-10' }],
  },
});

describe('scrub', () => {
  it('takes out an email address and a phone number and keeps the rest on one line', () => {
    expect(
      scrub('Call  the office on +91 98450 12345\nor mail rao@school.test about the trip'),
    ).toBe('Call the office on or mail about the trip');
    expect(scrub('Landline 080-23456789 or 9845012345 or 098450 12345 please')).toBe(
      'Landline or or please',
    );
  });

  it('keeps a date, a page range and a mark that look like numbers', () => {
    expect(scrub('Submit the project by 2026-12-20, pages 12 to 15, 20-12-2026, 100 marks')).toBe(
      'Submit the project by 2026-12-20, pages 12 to 15, 20-12-2026, 100 marks',
    );
  });

  it('puts "the student" for the child’s own first, last and full name, in any case', () => {
    const names = ['Aarav', 'Sharma'];
    expect(scrub('Aarav Sharma won the inter-school science quiz', names)).toBe(
      'the student won the inter-school science quiz',
    );
    expect(scrub('Tell AARAV and sharma to bring the form. Sharmaji too', names)).toBe(
      'Tell the student and the student to bring the form. Sharmaji too',
    );
  });

  it('leaves a one-letter part of the name alone, so an initial does not rename every letter', () => {
    expect(scrub('K went home with Sharma and k too', ['K Sharma'])).toBe(
      'K went home with the student and k too',
    );
  });

  it('takes out a name given with a title and a street address', () => {
    expect(scrub('Ask Ravi sir or Mrs Rao; bring the form to 14 MG Road, Indiranagar')).toBe(
      'Ask a teacher or a teacher; bring the form to an address',
    );
  });

  it('cuts a long text at the limit with an ellipsis', () => {
    const text = scrub('word '.repeat(100), [], 20);
    expect(text.length).toBeLessThanOrEqual(20);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('dates', () => {
  it('names the weekday of a date', () => {
    expect(weekdayOf(TODAY)).toBe('Tuesday');
  });

  it('counts the days between two dates, negative backwards', () => {
    expect(daysBetween(TODAY, '2026-11-20')).toBe(3);
    expect(daysBetween(TODAY, '2026-11-10')).toBe(-7);
  });
});

describe('renderSummary', () => {
  it('says each source that could not be read is not available, and invents nothing', () => {
    const text = renderSummary(empty());
    expect(text).toContain('Today is Tuesday, 2026-11-17');
    expect(text).toContain('CLASS: none at present.');
    for (const source of ['ATTENDANCE', 'MARKS', 'EXAMS', 'HOMEWORK', 'FEES', 'TIMETABLE']) {
      expect(text).toContain(`${source}: not available right now.`);
    }
    expect(text).toContain('EVENTS AND HOLIDAYS: not available right now.');
    expect(text).toContain('ACHIEVEMENTS: not available right now.');
  });

  it('says plainly when a source is readable and has nothing', () => {
    const text = renderSummary({
      ...empty(),
      results: [],
      upcomingExams: [],
      homework: [],
      events: [],
      timetable: [],
      stars: { total: 0, silver: 0, gold: 0, platinum: 0, recent: [] },
      fees: { billed: false, totalPayable: '0.00', paid: '0.00', balance: '0.00', instalments: [] },
    });
    expect(text).toContain('no result has been published yet');
    expect(text).toContain('no exam is coming up');
    expect(text).toContain('no diary entry in the last three days');
    expect(text).toContain('no fee structure applies');
    expect(text).toContain('no periods are set up');
    expect(text).toContain('none coming up');
    expect(text).toContain('no star yet');
  });

  it('carries the seven sources of a child as plain lines', () => {
    const text = renderSummary(full());
    expect(text).toContain('CLASS: 7th.');
    expect(text).toContain('today half day; this month (2026-11) 91.5% with 1 absent day(s)');
    expect(text).toContain(
      'Unit Test 1: 80/100 (80%, grade A, passed); Mathematics 45/50, Science absent',
    );
    expect(text).toContain('Unit Test 2: 2026-11-20 to 2026-11-24');
    expect(text).toContain('2026-11-17 Mathematics: Exercise 4.2');
    expect(text).toContain('balance Rs 32000.00');
    expect(text).toContain('no. 2 Rs 32000.00 due 2026-12-15 (upcoming)');
    expect(text).toContain('Tuesday: 08:30-09:10 Mathematics');
    expect(text).toContain('Annual Day: 2026-11-25');
    expect(text).toContain('Gold star on 2026-11-10');
  });

  it('names nobody and carries no contact detail, whatever a teacher typed', () => {
    const facts = full();
    facts.homework = [
      { date: TODAY, subject: 'English', description: 'Ask mrs.rao@school.test or 98450 12345' },
    ];
    const text = renderSummary(facts);
    expect(text).not.toMatch(/@/);
    expect(text).not.toMatch(/\d{5}\s?\d{5}/);
  });
});

describe('suggestionsOf', () => {
  it('always has a general question, and at most three questions', () => {
    for (const facts of [empty(), full()]) {
      const asked = suggestionsOf(facts);
      expect(asked.length).toBeGreaterThanOrEqual(1);
      expect(asked.length).toBeLessThanOrEqual(3);
    }
    expect(suggestionsOf(empty())).toEqual([
      'How is my attendance this month?',
      'What is on my timetable today?',
    ]);
  });

  it('asks about the fee only when money is open and an instalment is overdue, due or within a week', () => {
    const facts = full();
    expect(suggestionsOf(facts)).not.toContain('When is my next fee due?');
    facts.fees!.instalments[1]!.dueDate = '2026-11-22';
    expect(suggestionsOf(facts)).toContain('When is my next fee due?');
    facts.fees!.instalments[1] = {
      no: 2,
      dueDate: '2026-11-01',
      amountDue: '1.00',
      status: 'overdue',
    };
    expect(suggestionsOf(facts)).toContain('When is my next fee due?');
    facts.fees!.balance = '0.00';
    expect(suggestionsOf(facts)).not.toContain('When is my next fee due?');
    facts.fees = { ...facts.fees!, billed: false, balance: '5.00' };
    expect(suggestionsOf(facts)).not.toContain('When is my next fee due?');
  });

  it('asks about the exam only when one starts within a week or is on now', () => {
    const facts = full();
    expect(suggestionsOf(facts)).toContain('When is my next exam?');
    facts.upcomingExams = [{ name: 'Annual', startDate: '2026-12-20', endDate: '2026-12-30' }];
    expect(suggestionsOf(facts)).not.toContain('When is my next exam?');
    facts.upcomingExams = [{ name: 'On now', startDate: '2026-11-15', endDate: '2026-11-19' }];
    expect(suggestionsOf(facts)).toContain('When is my next exam?');
  });

  it('counts an exam exactly seven days ahead as coming up, and one eight days ahead as not', () => {
    const facts = full();
    facts.upcomingExams = [{ name: 'Unit test', startDate: '2026-11-24', endDate: '2026-11-24' }];
    expect(suggestionsOf(facts)).toContain('When is my next exam?');
    facts.upcomingExams = [{ name: 'Unit test', startDate: '2026-11-25', endDate: '2026-11-25' }];
    expect(suggestionsOf(facts)).not.toContain('When is my next exam?');
  });

  it('offers, over the children it can be asked about, exactly the questions the rules name', () => {
    const due = full();
    due.fees!.instalments[1]!.dueDate = '2026-11-18';
    // Nothing coming up leaves room for the general questions; a child with no records gets the other two.
    const quiet = full();
    quiet.upcomingExams = [];
    const asked = [due, quiet, empty()].flatMap((facts) => suggestionsOf(facts));
    expect(new Set(asked)).toEqual(new Set(SUGGESTED_QUESTIONS));
  });

  it('puts the fee and exam questions first and keeps one general question with both', () => {
    const facts = full();
    facts.fees!.instalments[1]!.dueDate = '2026-11-18';
    const asked = suggestionsOf(facts);
    expect(asked).toEqual([
      'When is my next fee due?',
      'When is my next exam?',
      'How is my attendance this month?',
    ]);
  });
});
