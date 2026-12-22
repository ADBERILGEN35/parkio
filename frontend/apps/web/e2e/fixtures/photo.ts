import { deflateSync } from 'node:zlib';

/**
 * A real, decodable test photo built at run time: the share wizard decodes and reduces the
 * chosen photo in the browser, so a few fake JPEG header bytes are refused at the photo step.
 * Generated here (no binary literal) so the secret scan never sees a high-entropy blob.
 */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/**
 * Solid-colour RGB PNG; `shade` varies the colour so photos can differ when a test needs it. The
 * default size is one the share wizard takes: it refuses a shorter side under 480 px.
 */
export function createTestPng(width = 640, height = 480, shade = 0): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) {
    row[1 + x * 3] = 40 + (shade % 200);
    row[2 + x * 3] = 120;
    row[3 + x * 3] = 200;
  }
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A `setInputFiles` payload with a decodable photo under the given base name (`spot` -> `spot.png`). */
export function testPhotoFile(baseName = 'spot', shade = 0) {
  return { name: `${baseName}.png`, mimeType: 'image/png', buffer: createTestPng(640, 480, shade) };
}
