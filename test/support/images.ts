import { crc32, deflateSync } from 'node:zlib';

/** Small pictures built byte by byte, for the tests of what a page can draw. */

function chunk(name: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(name, 'latin1'), data]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, check]);
}

export interface PngParts {
  width?: number;
  height?: number;
  bits?: number;
  /** 0 grey, 2 colour, 3 palette, 4 grey with alpha, 6 colour with alpha. */
  colorType?: number;
  interlace?: number;
  /** The unpacked lines, each begun by its filter byte; black lines with no filter when left out. */
  lines?: Buffer;
  /** Chunks between the header and the picture (`PLTE`, `tRNS`). */
  extra?: readonly [name: string, data: Buffer][];
}

const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** A PNG with these parts; by default a sound 2 by 2 colour picture with transparency. */
export function png(parts: PngParts = {}): Buffer {
  const { width = 2, height = 2, bits = 8, colorType = 6, interlace = 0, extra = [] } = parts;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([bits, colorType, 0, 0, interlace], 8);
  const line = 1 + Math.ceil((width * (CHANNELS[colorType] ?? 1) * bits) / 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...extra.map(([name, data]) => chunk(name, data)),
    chunk('IDAT', deflateSync(parts.lines ?? Buffer.alloc(line * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A JPEG as far as a page reads it: the start, one frame header of a 1 by 1 colour picture, and the end. */
export const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x03, 0x01, 0x22, 0x00, 0x02,
  0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
]);
