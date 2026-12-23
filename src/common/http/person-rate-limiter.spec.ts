import { FixedClock } from '../time/clock.js';
import { PERSON_RATE_WINDOWS, PersonRateLimiter } from './person-rate-limiter.js';

const ASHA = '0192f6a1-7c40-7e21-8b55-0000000000a1';
const RAVI = '0192f6a1-7c40-7e21-8b55-0000000000b2';

function setUp(): { clock: FixedClock; limiter: PersonRateLimiter } {
  const clock = new FixedClock('2026-12-23T06:00:00.000Z');
  return { clock, limiter: new PersonRateLimiter(clock, PERSON_RATE_WINDOWS) };
}

/** Calls `count` times, `gapMs` apart, and answers what each call got. */
function calls(
  clock: FixedClock,
  limiter: PersonRateLimiter,
  count: number,
  gapMs: number,
  personId = ASHA,
): (number | null)[] {
  const answers: (number | null)[] = [];
  for (let i = 0; i < count; i++) {
    if (i > 0) clock.advance(gapMs);
    answers.push(limiter.take(personId));
  }
  return answers;
}

describe('PersonRateLimiter (API design 18.1)', () => {
  it('lets 40 calls through in a second and refuses the 41st for the rest of that second', () => {
    const { clock, limiter } = setUp();
    expect(calls(clock, limiter, 40, 10).every((answer) => answer === null)).toBe(true);
    clock.advance(10);
    // The first call leaves the window at 1,000 ms; it is now 400 ms: 600 ms to wait, rounded up.
    expect(limiter.take(ASHA)).toBe(1);
    clock.advance(600);
    expect(limiter.take(ASHA)).toBeNull();
  });

  it('lets a screen that opens with 25 calls at once through, as the section picker of a 23-class school does', () => {
    const { limiter } = setUp();
    const answers = Array.from({ length: 25 }, () => limiter.take(ASHA));
    expect(answers.every((answer) => answer === null)).toBe(true);
  });

  it('does not count a refused call, so waiting the answered time is enough', () => {
    const { clock, limiter } = setUp();
    calls(clock, limiter, 40, 0);
    for (let i = 0; i < 10; i++) expect(limiter.take(ASHA)).toBe(1);
    clock.advance(1000);
    expect(calls(clock, limiter, 40, 0).every((answer) => answer === null)).toBe(true);
  });

  it('refuses the 201st call in 10 seconds even when no second holds more than 40', () => {
    const { clock, limiter } = setUp();
    // One call every 45 ms: never more than 23 in a second.
    const answers = calls(clock, limiter, 200, 45);
    expect(answers.every((answer) => answer === null)).toBe(true);
    clock.advance(45);
    // The first of the 200 was at 0 and leaves the 10-second window at 10,000; it is now 9,000.
    expect(limiter.take(ASHA)).toBe(1);
    clock.advance(1000);
    expect(limiter.take(ASHA)).toBeNull();
  });

  it('refuses the 601st call in a minute and says when the oldest leaves it', () => {
    const { clock, limiter } = setUp();
    // One call every 85 ms stays under 40 a second and 200 in 10 seconds (118).
    const answers = calls(clock, limiter, 600, 85);
    expect(answers.every((answer) => answer === null)).toBe(true);
    clock.advance(85);
    // 600 calls span 50,915 ms; now is 51,000; the first leaves the minute at 60,000.
    expect(limiter.take(ASHA)).toBe(9);
    clock.advance(9000);
    expect(limiter.take(ASHA)).toBeNull();
  });

  it('counts each person apart', () => {
    const { clock, limiter } = setUp();
    calls(clock, limiter, 40, 0, ASHA);
    expect(limiter.take(ASHA)).toBe(1);
    expect(calls(clock, limiter, 40, 0, RAVI).every((answer) => answer === null)).toBe(true);
  });

  it('limits nothing when it has no windows', () => {
    const clock = new FixedClock();
    const limiter = new PersonRateLimiter(clock, []);
    expect(calls(clock, limiter, 500, 0).every((answer) => answer === null)).toBe(true);
  });

  it('forgets a person whose calls have all left the longest window', () => {
    const { clock, limiter } = setUp();
    limiter.take(RAVI);
    clock.advance(60_001);
    // 1,000 admitted calls trigger the clean-up; Ravi's lone call is a minute old by then.
    for (let i = 0; i < 1000; i++) {
      clock.advance(600);
      limiter.take(`0192f6a1-7c40-7e21-8b55-${String(i).padStart(12, '0')}`);
    }
    const remembered = (limiter as unknown as { calls: Map<string, number[]> }).calls;
    expect(remembered.has(RAVI)).toBe(false);
    expect(remembered.size).toBeLessThan(1000);
  });
});
