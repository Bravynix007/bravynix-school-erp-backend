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
  it('lets 3 calls through in a second and refuses the 4th for the rest of that second', () => {
    const { clock, limiter } = setUp();
    expect(calls(clock, limiter, 3, 100)).toEqual([null, null, null]);
    clock.advance(100);
    // The first call left the window at 1,000 ms; it is now 300 ms: 700 ms to wait, rounded up.
    expect(limiter.take(ASHA)).toBe(1);
    clock.advance(700);
    expect(limiter.take(ASHA)).toBeNull();
  });

  it('does not count a refused call, so waiting the answered time is enough', () => {
    const { clock, limiter } = setUp();
    calls(clock, limiter, 3, 0);
    for (let i = 0; i < 10; i++) expect(limiter.take(ASHA)).toBe(1);
    clock.advance(1000);
    expect(calls(clock, limiter, 3, 0)).toEqual([null, null, null]);
  });

  it('refuses the 21st call in 10 seconds even when no second holds more than 3', () => {
    const { clock, limiter } = setUp();
    // One call every 450 ms: never more than 3 in a second.
    const answers = calls(clock, limiter, 20, 450);
    expect(answers.every((answer) => answer === null)).toBe(true);
    clock.advance(450);
    // The first of the 20 was at 0 and leaves the 10-second window at 10,000; it is now 9,000.
    expect(limiter.take(ASHA)).toBe(1);
    clock.advance(1000);
    expect(limiter.take(ASHA)).toBeNull();
  });

  it('refuses the 101st call in a minute and says when the oldest leaves it', () => {
    const { clock, limiter } = setUp();
    // One call every 520 ms stays under 3 a second and 20 in 10 seconds (19.2).
    const answers = calls(clock, limiter, 100, 520);
    expect(answers.every((answer) => answer === null)).toBe(true);
    clock.advance(520);
    // 100 calls span 51,480 ms; now is 52,000; the first leaves the minute at 60,000.
    expect(limiter.take(ASHA)).toBe(8);
    clock.advance(8000);
    expect(limiter.take(ASHA)).toBeNull();
  });

  it('counts each person apart', () => {
    const { clock, limiter } = setUp();
    calls(clock, limiter, 3, 0, ASHA);
    expect(limiter.take(ASHA)).toBe(1);
    expect(calls(clock, limiter, 3, 0, RAVI)).toEqual([null, null, null]);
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
