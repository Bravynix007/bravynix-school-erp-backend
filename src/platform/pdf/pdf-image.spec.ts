import { JPEG, png } from '../../../test/support/images.js';
import { printableImage } from './pdf-image.js';

describe('printableImage', () => {
  it.each([
    ['a JPEG', JPEG],
    ['a colour PNG with transparency', png()],
    ['a colour PNG', png({ colorType: 2 })],
    ['a grey PNG of one bit', png({ colorType: 0, bits: 1, width: 9 })],
    ['a 16-bit PNG', png({ bits: 16 })],
    ['a palette PNG', png({ colorType: 3, bits: 4, extra: [['PLTE', Buffer.alloc(6)]] })],
    [
      'a see-through palette PNG',
      png({
        colorType: 3,
        extra: [
          ['PLTE', Buffer.alloc(3)],
          ['tRNS', Buffer.alloc(1)],
        ],
      }),
    ],
  ])('draws %s', (_name, bytes) => {
    expect(printableImage(bytes)).toBe(true);
  });

  it.each([
    ['a WebP picture', Buffer.from('RIFF0000WEBPVP8 ')],
    ['nothing', Buffer.alloc(0)],
    ['a JPEG with no frame', Buffer.from([0xff, 0xd8, 0xff, 0xd9])],
    ['a PNG cut short', png().subarray(0, 40)],
    ['a PNG with no end', png().subarray(0, png().length - 12)],
    ['a PNG of no known colour', png({ colorType: 5 })],
    ['a PNG of no known depth', png({ bits: 3 })],
    ['a PNG wider than a page takes', png({ width: 5000, lines: Buffer.alloc(1) })],
    ['a PNG of no width', png({ width: 0, lines: Buffer.alloc(2) })],
    ['an interlaced PNG', png({ interlace: 1 })],
    ['a palette PNG with no palette', png({ colorType: 3 })],
    [
      'a see-through palette PNG of four bits',
      png({
        colorType: 3,
        bits: 4,
        extra: [
          ['PLTE', Buffer.alloc(3)],
          ['tRNS', Buffer.alloc(1)],
        ],
      }),
    ],
    ['a PNG with too few lines', png({ lines: Buffer.alloc(9) })],
    ['a PNG with too many lines', png({ lines: Buffer.alloc(27) })],
    ['a PNG with a filter that does not exist', png({ lines: Buffer.alloc(18, 9) })],
  ])('does not draw %s', (_name, bytes) => {
    expect(printableImage(bytes)).toBe(false);
  });

  it('does not draw a PNG whose picture is damaged', () => {
    const bytes = png();
    // The packed data starts after the header chunk and the name of the picture chunk.
    bytes.fill(0xaa, 41, 45);
    expect(printableImage(bytes)).toBe(false);
  });
});
