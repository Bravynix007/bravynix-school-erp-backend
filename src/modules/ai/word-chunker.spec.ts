import { WordChunker } from './word-chunker.js';

describe('WordChunker', () => {
  it('holds back a word that may continue and sends whole words only', () => {
    const chunker = new WordChunker();
    expect(chunker.push('Your attend')).toBe('Your ');
    expect(chunker.push('ance is ')).toBe('attendance is ');
    expect(chunker.push('92 per')).toBe('92 ');
    expect(chunker.push('cent.')).toBe('');
    expect(chunker.flush()).toBe('percent.');
  });

  it('cuts at a line break when there is no space', () => {
    const chunker = new WordChunker();
    expect(chunker.push('one\ntwo')).toBe('one\n');
    expect(chunker.flush()).toBe('two');
  });

  it('joins back into the text unchanged, whatever the pieces', () => {
    const text = 'Your attendance is 92 percent this month.\nKeep it up, well done!';
    for (const size of [1, 2, 3, 7, 50]) {
      const chunker = new WordChunker();
      let joined = '';
      for (let at = 0; at < text.length; at += size)
        joined += chunker.push(text.slice(at, at + size));
      expect(joined + chunker.flush()).toBe(text);
    }
  });

  it('has nothing left after a flush', () => {
    const chunker = new WordChunker();
    chunker.push('word');
    expect(chunker.flush()).toBe('word');
    expect(chunker.flush()).toBe('');
  });
});
