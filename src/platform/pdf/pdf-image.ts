import { inflateSync } from 'node:zlib';
import PDFDocument from 'pdfkit';

/** The largest picture a page takes: wider or taller than this is refused before it is unpacked. */
const MAX_SIDE = 2048;

/**
 * The most a PNG may unpack to: the largest picture at 8 bits with transparency. Drawing one takes several times its
 * unpacked size in memory, which a small file of 16 bits would otherwise run past what the server has.
 */
const MAX_UNPACKED = (1 + MAX_SIDE * 4) * MAX_SIDE;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The values each pixel of a PNG holds, by its colour type. */
const PNG_CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** The chunks of a PNG by name, or `undefined` when the file ends before its last chunk. */
function chunksOf(bytes: Buffer): { name: string; data: Buffer }[] | undefined {
  const chunks: { name: string; data: Buffer }[] = [];
  let at = PNG_SIGNATURE.length;
  while (at + 12 <= bytes.length) {
    const size = bytes.readUInt32BE(at);
    const name = bytes.toString('latin1', at + 4, at + 8);
    const end = at + 8 + size;
    if (end + 4 > bytes.length) return undefined;
    chunks.push({ name, data: bytes.subarray(at + 8, end) });
    if (name === 'IEND') return chunks;
    at = end + 4;
  }
  return undefined;
}

/**
 * Whether the PDF library can unpack this PNG. It unpacks a picture with transparency after the call that drew it has
 * returned, so a damaged one would end the process rather than fail the job: every line is checked here first. An
 * interlaced picture is not taken.
 */
function drawablePng(bytes: Buffer): boolean {
  const chunks = chunksOf(bytes);
  const header = chunks?.[0];
  if (!chunks || header?.name !== 'IHDR' || header.data.length !== 13) return false;
  const width = header.data.readUInt32BE(0);
  const height = header.data.readUInt32BE(4);
  const [bits, colorType, compression, filter, interlace] = header.data.subarray(8);
  const channels = PNG_CHANNELS[colorType!];
  if (channels === undefined || ![1, 2, 4, 8, 16].includes(bits!)) return false;
  if (width < 1 || width > MAX_SIDE || height < 1 || height > MAX_SIDE) return false;
  if (compression !== 0 || filter !== 0 || interlace !== 0) return false;
  const has = (name: string) => chunks.some((chunk) => chunk.name === name);
  if (colorType === 3 && !has('PLTE')) return false;
  // The library reads a see-through palette one byte to a pixel.
  if (colorType === 3 && has('tRNS') && bits !== 8) return false;

  const line = 1 + Math.ceil((width * channels * bits!) / 8);
  if (line * height > MAX_UNPACKED) return false;
  const data = Buffer.concat(chunks.filter((c) => c.name === 'IDAT').map((c) => c.data));
  let pixels: Buffer;
  try {
    pixels = inflateSync(data, { maxOutputLength: line * height });
  } catch {
    return false;
  }
  if (pixels.length !== line * height) return false;
  for (let row = 0; row < height; row++) {
    if (pixels[row * line]! > 4) return false;
  }
  return true;
}

/**
 * Whether a picture can be drawn on a page: a sound JPEG or PNG. A WebP picture, which an upload may also be, cannot.
 */
export function printableImage(bytes: Buffer): boolean {
  if (bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return drawablePng(bytes);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return false;
  try {
    // A JPEG goes into the page as it is: drawing it on a page that is thrown away reads its size, and fails here
    // when the file has none.
    new PDFDocument().image(bytes, 0, 0);
    return true;
  } catch {
    return false;
  }
}
