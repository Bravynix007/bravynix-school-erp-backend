import { fullName } from './fee-receipt.snapshot.js';

describe('fullName', () => {
  it('joins the first and last name, and is the first name alone when there is no last', () => {
    expect(fullName('Diya', 'Rao')).toBe('Diya Rao');
    expect(fullName('Diya', null)).toBe('Diya');
    expect(fullName('Diya', '')).toBe('Diya');
  });
});
