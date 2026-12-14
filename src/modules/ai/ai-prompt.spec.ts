import type { AiChatMessageRow } from './ai-chat.repository.js';
import { historyOf, PROMPT_VERSION, REFUSAL, systemPrompt } from './ai-prompt.js';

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

  it('lets the assistant help with learning, after it decides what kind of question it is', () => {
    const prompt = systemPrompt('x');
    expect(PROMPT_VERSION).toBe(2);
    // The decision comes first, then the refusal for what is neither kind, then the two ways of answering.
    const order = [
      'Before you answer, decide',
      'neither a records question nor a learning question',
      'records question use only the facts',
      'learning question answer from what you know',
    ].map((part) => prompt.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(prompt).toContain('under 150 words');
    expect(prompt).toContain('show the steps and give the answer');
    expect(prompt).toContain('say so instead of guessing');
  });

  it('declines, and politely points to school topics, for what is not about school', () => {
    expect(REFUSAL).toMatch(/^I can help only with school and learning questions\./);
    expect(REFUSAL).toContain('Ask me about');
    const prompt = systemPrompt('x');
    expect(prompt).toContain('unsafe or unsuitable for a school student');
    expect(prompt).toContain('medical, legal or financial advice');
  });

  it('keeps names of the family and the school out of the answers, but lets a lesson name a scientist', () => {
    const prompt = systemPrompt('x');
    expect(prompt).toContain(
      'Never name or guess the name of the student, their family, teachers or classmates',
    );
    expect(prompt).toContain('scientists or leaders in history, may be named');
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
