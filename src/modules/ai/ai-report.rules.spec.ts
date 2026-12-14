import { AppException } from '../../common/http/app-exception.js';
import {
  chatCopyUpTo,
  reasonLabel,
  requireComment,
  requireMove,
  requireResolutionNote,
} from './ai-report.rules.js';

const message = (id: string, sender: number, content: string, at: string) => ({
  id,
  sender,
  content,
  created_at: new Date(at),
});

const thrown = (run: () => void): AppException => {
  try {
    run();
  } catch (error) {
    return error as AppException;
  }
  throw new Error('nothing was thrown');
};

describe('the rules of an AI report', () => {
  it('needs a comment only when the reason is Other', () => {
    expect(() => requireComment(1, undefined)).not.toThrow();
    expect(() => requireComment(2, undefined)).not.toThrow();
    expect(() => requireComment(3, 'It gave the wrong date')).not.toThrow();
    for (const comment of [undefined, '', '   ']) {
      const error = thrown(() => requireComment(3, comment));
      expect([error.status, error.code]).toEqual([400, 'VALIDATION_FAILED']);
      expect(error.options.errors?.[0]).toMatchObject({ field: 'comment', code: 'REQUIRED' });
    }
  });

  it('moves New to In review or Resolved, and In review to Resolved, and nothing else', () => {
    expect(() => requireMove(1, 2)).not.toThrow();
    expect(() => requireMove(1, 3)).not.toThrow();
    expect(() => requireMove(2, 3)).not.toThrow();
    for (const [from, to] of [
      [2, 2],
      [2, 1],
      [3, 2],
      [3, 3],
      [1, 1],
    ] as const) {
      const error = thrown(() => requireMove(from, to));
      expect([error.status, error.code]).toEqual([409, 'INVALID_STATE']);
    }
  });

  it('needs a note to resolve and allows none to put a report in review', () => {
    expect(() => requireResolutionNote(3, 'Prompt changed')).not.toThrow();
    expect(() => requireResolutionNote(2, undefined)).not.toThrow();
    for (const note of [undefined, ' ']) {
      expect(thrown(() => requireResolutionNote(3, note)).options.errors?.[0]).toMatchObject({
        field: 'resolutionNote',
        code: 'REQUIRED',
      });
    }
    expect(thrown(() => requireResolutionNote(2, 'looking')).options.errors?.[0]).toMatchObject({
      field: 'resolutionNote',
      code: 'FIELD_NOT_ALLOWED',
    });
  });

  it('copies the chat up to and including the reported answer', () => {
    const messages = [
      message('q1', 1, 'First?', '2026-11-17T04:00:00Z'),
      message('a1', 2, 'First answer', '2026-11-17T04:00:05Z'),
      message('q2', 1, 'Second?', '2026-11-17T04:05:00Z'),
      message('a2', 2, 'Second answer', '2026-11-17T04:05:05Z'),
    ];
    expect(chatCopyUpTo(messages, 'a1')?.map((m) => m.id)).toEqual(['q1', 'a1']);
    const all = chatCopyUpTo(messages, 'a2')!;
    expect(all.map((m) => [m.id, m.sender])).toEqual([
      ['q1', 'user'],
      ['a1', 'assistant'],
      ['q2', 'user'],
      ['a2', 'assistant'],
    ]);
    expect(all[0]).toEqual({
      id: 'q1',
      sender: 'user',
      content: 'First?',
      createdAt: '2026-11-17T04:00:00.000Z',
    });
  });

  it('copies nothing for a message that is not there or is a question', () => {
    const messages = [
      message('q1', 1, 'First?', '2026-11-17T04:00:00Z'),
      message('a1', 2, 'First answer', '2026-11-17T04:00:05Z'),
    ];
    expect(chatCopyUpTo(messages, 'q1')).toBeUndefined();
    expect(chatCopyUpTo(messages, 'nope')).toBeUndefined();
    expect(chatCopyUpTo([], 'a1')).toBeUndefined();
  });

  it('names the reasons', () => {
    expect([1, 2, 3].map(reasonLabel)).toEqual(['Wrong answer', 'Suspicious or unsafe', 'Other']);
  });
});
