import { pause } from './pause.js';

describe('pause', () => {
  afterEach(() => vi.useRealTimers());

  it('waits the time given', async () => {
    vi.useFakeTimers();
    let finished = false;
    const waiting = (async () => {
      await pause(1000, new AbortController().signal);
      finished = true;
    })();
    await vi.advanceTimersByTimeAsync(999);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(finished).toBe(true);
  });

  it('ends at once when the signal aborts', async () => {
    vi.useFakeTimers();
    const stop = new AbortController();
    const waiting = pause(60_000, stop.signal);
    stop.abort();
    await expect(waiting).resolves.toBeUndefined();
  });
});
