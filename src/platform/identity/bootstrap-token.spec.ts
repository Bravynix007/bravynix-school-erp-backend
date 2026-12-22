import { bootstrapTokenMatches } from './bootstrap-token.js';

describe('bootstrapTokenMatches', () => {
  const expected = 'a-token-of-at-least-thirty-two-characters';

  it('accepts only the configured token', () => {
    expect(bootstrapTokenMatches(expected, expected)).toBe(true);
    expect(bootstrapTokenMatches(`${expected} `, expected)).toBe(false);
    expect(bootstrapTokenMatches(expected.slice(0, -1), expected)).toBe(false);
    expect(bootstrapTokenMatches(expected.toUpperCase(), expected)).toBe(false);
  });

  it('refuses a missing or empty token', () => {
    expect(bootstrapTokenMatches(undefined, expected)).toBe(false);
    expect(bootstrapTokenMatches('', expected)).toBe(false);
  });
});
