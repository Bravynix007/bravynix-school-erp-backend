import { renderPdf, textWriter } from './pdf-text.js';

/** Where each line of the page begins, from the text matrices of an uncompressed drawing. */
async function linesAt(text: string, centred: boolean): Promise<number> {
  let bottom = 0;
  await renderPdf({ margin: 50, title: 'test' }, (document) => {
    textWriter(document)(text, { x: 100, y: 100, width: 200, size: 12, centred });
    bottom = document.y;
  });
  return bottom;
}

const long = 'Twelve Temple Road, Jayanagar Fourth Block, Near the Old Lake, Bengaluru 560041';

/** The drawing of the long line, plain or bold. */
async function drawn(regular: boolean): Promise<string> {
  const pdf = await renderPdf({ margin: 50, title: 'test' }, (document) => {
    textWriter(document)(long, { x: 100, y: 100, width: 200, size: 12, regular });
  });
  return pdf.toString('latin1');
}

describe('textWriter', () => {
  it('wraps a centred text that is too wide onto as many lines as a plain one', async () => {
    const one = await linesAt('Twelve', true);
    const wrapped = await linesAt(long, true);
    expect(wrapped).toBeGreaterThan(one);
    expect(wrapped).toBe(await linesAt(long, false));
  });

  it('keeps a word wider than the line, and a text of no words, on the page', async () => {
    expect(await linesAt('a'.repeat(80), true)).toBeGreaterThan(await linesAt('a', true));
    await expect(linesAt('', true)).resolves.toBeGreaterThan(0);
  });

  it('sets Latin letters bold, and in the plain face when the text is regular', async () => {
    expect(await drawn(false)).toContain('/BaseFont /Helvetica-Bold');
    expect(await drawn(true)).not.toContain('/BaseFont /Helvetica-Bold');
  });
});
