import type { AiChatMessageRow } from './ai-chat.repository.js';
import { historyOf, REFUSAL, systemPrompt } from './ai-prompt.js';

const row = (sender: number, content: string): AiChatMessageRow =>
  ({ sender, content }) as AiChatMessageRow;

describe('the assistant’s prompt', () => {
  it('carries the rules, the refusal line and the summary', () => {
    const prompt = systemPrompt('Attendance: 92 percent.');
    expect(prompt).toContain(REFUSAL);
    expect(prompt).toContain('under 60 words');
    expect(prompt).toContain('Never invent');
    expect(prompt.endsWith('Attendance: 92 percent.')).toBe(true);
  });

  it('shows the model the latest messages, oldest first, with the right roles', () => {
    const rows = Array.from({ length: 14 }, (_, i) => row(i % 2 === 0 ? 1 : 2, `m${i}`));
    const history = historyOf(rows);
    expect(history).toHaveLength(10);
    expect(history[0]).toEqual({ role: 'user', text: 'm4' });
    expect(history[1]).toEqual({ role: 'assistant', text: 'm5' });
    expect(history.at(-1)).toEqual({ role: 'assistant', text: 'm13' });
  });

  it('keeps to about 3000 characters, but always the latest message', () => {
    const history = historyOf([row(1, 'a'.repeat(2000)), row(2, 'b'.repeat(2000))]);
    expect(history).toEqual([{ role: 'assistant', text: 'b'.repeat(2000) }]);
    expect(historyOf([row(1, 'c'.repeat(5000))])).toHaveLength(1);
    expect(historyOf([])).toEqual([]);
  });
});
