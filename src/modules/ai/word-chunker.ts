/**
 * Turns the pieces a model sends, which may cut a word in two, into pieces that end between words, so the phone shows
 * the answer word by word and never half a word (API design 10.24). Joined together, the pieces are the text, unchanged.
 */
export class WordChunker {
  private pending = '';

  /** Adds text; answers what can be shown now (up to the last space), or nothing. */
  push(text: string): string {
    this.pending += text;
    const cut = Math.max(this.pending.lastIndexOf(' '), this.pending.lastIndexOf('\n'));
    if (cut < 0) return '';
    const ready = this.pending.slice(0, cut + 1);
    this.pending = this.pending.slice(cut + 1);
    return ready;
  }

  /** What is left when the model has finished. */
  flush(): string {
    const rest = this.pending;
    this.pending = '';
    return rest;
  }
}
