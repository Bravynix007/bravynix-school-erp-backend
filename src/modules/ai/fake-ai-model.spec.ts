import { FakeAiModel } from './fake-ai-model.js';

const request = (signal = new AbortController().signal) => ({
  system: 'rules',
  history: [],
  question: 'How is my attendance?',
  signal,
});

describe('FakeAiModel', () => {
  it('answers the next answer in pieces that together are the text, then the default', async () => {
    const model = new FakeAiModel();
    model.answerNext('Your marks went up in the last test.');
    const pieces: string[] = [];
    const answer = await model.stream(request(), (text) => pieces.push(text));
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join('')).toBe('Your marks went up in the last test.');
    expect(answer.text).toBe(pieces.join(''));
    expect(answer.outputTokens).toBeGreaterThan(0);
    expect((await model.stream(request(), () => undefined)).text).toBe(
      'Your attendance is looking good this month.',
    );
    expect(model.requests).toHaveLength(2);
  });

  it('fails once when told to, and forgets everything on reset', async () => {
    const model = new FakeAiModel();
    model.failNext(new Error('down'));
    await expect(model.stream(request(), () => undefined)).rejects.toThrow('down');
    await expect(model.stream(request(), () => undefined)).resolves.toBeDefined();
    model.reset();
    expect(model.requests).toHaveLength(0);
  });

  it('holds a call until it is cancelled', async () => {
    const model = new FakeAiModel();
    model.holdNext();
    const controller = new AbortController();
    const pieces: string[] = [];
    const running = model.stream(request(controller.signal), (text) => pieces.push(text));
    controller.abort();
    await expect(running).rejects.toThrow('cancelled');
    expect(pieces).toEqual(['One moment ']);
  });
});
