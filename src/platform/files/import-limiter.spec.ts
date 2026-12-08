import { FixedClock } from '../../common/time/clock.js';
import { AppException } from '../../common/http/app-exception.js';
import { ImportLimiter } from './import-limiter.js';

describe('ImportLimiter', () => {
  const clock = new FixedClock('2026-12-07T10:00:00.000Z');

  it('takes 5 tries a minute for one person and refuses the sixth with the wait', () => {
    clock.set('2026-12-07T10:00:00.000Z');
    const limiter = new ImportLimiter(clock);
    for (let i = 0; i < 5; i += 1) {
      limiter.check('user-1');
      clock.advance(1000);
    }
    let refusal: unknown;
    try {
      limiter.check('user-1');
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(AppException);
    expect(refusal).toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      options: { retryAfterSeconds: 55 },
    });
  });

  it('counts each person apart, and forgets a try after a minute', () => {
    clock.set('2026-12-07T10:00:00.000Z');
    const limiter = new ImportLimiter(clock);
    for (let i = 0; i < 5; i += 1) limiter.check('user-1');
    expect(() => limiter.check('user-2')).not.toThrow();
    expect(() => limiter.check('user-1')).toThrow(AppException);
    clock.advance(60_000);
    expect(() => limiter.check('user-1')).not.toThrow();
  });

  it('counts a try that is refused too', () => {
    clock.set('2026-12-07T10:00:00.000Z');
    const limiter = new ImportLimiter(clock);
    for (let i = 0; i < 5; i += 1) limiter.check('user-1');
    for (let i = 0; i < 3; i += 1) expect(() => limiter.check('user-1')).toThrow(AppException);
    clock.advance(59_000);
    expect(() => limiter.check('user-1')).toThrow(AppException);
    clock.advance(1000);
    expect(() => limiter.check('user-1')).not.toThrow();
  });

  it('forgets a person whose tries are all older than a minute, so nobody is kept for good', () => {
    clock.set('2026-12-07T10:00:00.000Z');
    const limiter = new ImportLimiter(clock);
    limiter.check('user-1');
    limiter.check('user-2');
    clock.advance(61_000);
    limiter.check('user-3');
    expect((limiter as unknown as { tries: Map<string, number[]> }).tries.size).toBe(1);
  });
});
