/**
 * The pictures of custom cards. Everything here is pure, so that the browser
 * and the server judge the same bytes in the same way.
 */

export const CUSTOM_IMAGE_SIDE = 240;
export const MAX_CUSTOM_IMAGE_BYTES = 40 * 1024;
/** For one deck, and so for one room. */
export const MAX_CUSTOM_IMAGES = 20;
export const MAX_CUSTOM_IMAGES_TOTAL_BYTES =
  MAX_CUSTOM_IMAGES * MAX_CUSTOM_IMAGE_BYTES;

const CUSTOM_IMAGE_ID_PATTERN = /^[0-9a-f]{64}$/u;

/** Whether this is the lowercase hexadecimal SHA-256 that names an image. */
export function isCustomImageId(value: unknown): value is string {
  return typeof value === "string" && CUSTOM_IMAGE_ID_PATTERN.test(value);
}

export type CustomImageProblem =
  | "SIZE"
  | "NOT_JPEG"
  | "STRUCTURE"
  | "METADATA"
  | "DIMENSIONS"
  | "TRAILING_DATA";

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const DQT = 0xdb;
const DHT = 0xc4;
const DRI = 0xdd;
const COM = 0xfe;
const BASELINE = 0xc0;
const PROGRESSIVE = 0xc2;
const APP0 = 0xe0;
/** An encoder writes about ten scans; more only cost the viewer time. */
const MAX_SCANS = 64;

type Segment = {
  marker: number;
  /** Where the 0xFF of the marker is. */
  start: number;
  /** The contents, after the two bytes of the length. */
  body: Uint8Array;
  end: number;
};

/** The segment at this position, or null when it is not a complete one. */
function segmentAt(bytes: Uint8Array, start: number): Segment | null {
  if (start + 4 > bytes.length || bytes[start] !== 0xff) return null;
  const length = bytes[start + 2]! * 256 + bytes[start + 3]!;
  const end = start + 2 + length;
  if (length < 2 || end > bytes.length) return null;
  return {
    marker: bytes[start + 1]!,
    start,
    body: bytes.subarray(start + 4, end),
    end
  };
}

/** Where the marker after the compressed data is, or the end of the bytes. */
function scanDataEnd(bytes: Uint8Array, start: number): number {
  for (let index = start; index + 1 < bytes.length; index += 1) {
    if (bytes[index] !== 0xff) continue;
    const next = bytes[index + 1]!;
    // A stuffed zero and restart markers belong to the data.
    if (next !== 0 && (next < 0xd0 || next > 0xd7)) return index;
  }
  return bytes.length;
}

/** "JFIF", version 1.x, any density, and no thumbnail. */
function isPlainJfif(body: Uint8Array): boolean {
  return (
    body.length === 14 &&
    [0x4a, 0x46, 0x49, 0x46, 0, 1].every((byte, at) => body[at] === byte) &&
    body[7]! <= 2 &&
    body[12] === 0 &&
    body[13] === 0
  );
}

function areQuantizationTables(body: Uint8Array): boolean {
  let at = 0;
  while (at < body.length) {
    const precision = body[at]! >> 4;
    if (precision > 1 || (body[at]! & 15) > 3) return false;
    at += 1 + 64 * (precision + 1);
  }
  return body.length > 0 && at === body.length;
}

function areHuffmanTables(body: Uint8Array): boolean {
  let at = 0;
  while (at < body.length) {
    if (at + 17 > body.length) return false;
    if (body[at]! >> 4 > 1 || (body[at]! & 15) > 3) return false;
    let symbols = 0;
    for (let index = 1; index <= 16; index += 1) symbols += body[at + index]!;
    if (symbols > 256) return false;
    at += 17 + symbols;
  }
  return body.length > 0 && at === body.length;
}

/** The IDs of the components, or null for a frame no encoder writes. */
function frameComponents(body: Uint8Array): number[] | null {
  const count = body[5];
  if (
    body[0] !== 8 ||
    (count !== 1 && count !== 3) ||
    body.length !== 6 + 3 * count
  ) return null;
  const ids: number[] = [];
  for (let at = 6; at < body.length; at += 3) {
    const horizontal = body[at + 1]! >> 4;
    const vertical = body[at + 1]! & 15;
    if (
      ids.includes(body[at]!) ||
      horizontal < 1 || horizontal > 4 ||
      vertical < 1 || vertical > 4 ||
      body[at + 2]! > 3
    ) return null;
    ids.push(body[at]!);
  }
  return ids;
}

function isScanHeader(body: Uint8Array, components: readonly number[]): boolean {
  const count = body[0];
  if (
    count === undefined ||
    count < 1 ||
    count > components.length ||
    body.length !== 4 + 2 * count
  ) return false;
  const ids = Array.from({ length: count }, (_, index) => body[1 + 2 * index]!);
  return new Set(ids).size === count &&
    ids.every((id) => components.includes(id));
}

/**
 * Why these bytes are not a picture that may be shown to other players, or
 * null when they are: one 240x240 JPEG without metadata and nothing else.
 * It walks forward through any input once and never throws.
 */
export function customImageProblem(
  bytes: Uint8Array
): CustomImageProblem | null {
  if (bytes.length > MAX_CUSTOM_IMAGE_BYTES) return "SIZE";
  if (bytes[0] !== 0xff || bytes[1] !== SOI) return "NOT_JPEG";
  let at = 2;
  let components: number[] | null = null;
  let scans = 0;
  for (;;) {
    if (bytes[at] === 0xff && bytes[at + 1] === EOI) {
      if (scans === 0) return "STRUCTURE";
      return at + 2 === bytes.length ? null : "TRAILING_DATA";
    }
    const segment = segmentAt(bytes, at);
    if (!segment) return "STRUCTURE";
    const { marker, body } = segment;
    at = segment.end;
    if (marker === COM || (marker >= APP0 && marker <= 0xef)) {
      const isLeadingJfif =
        marker === APP0 && segment.start === 2 && isPlainJfif(body);
      if (!isLeadingJfif) return "METADATA";
    } else if (marker === DQT) {
      if (!areQuantizationTables(body)) return "STRUCTURE";
    } else if (marker === DHT) {
      if (!areHuffmanTables(body)) return "STRUCTURE";
    } else if (marker === DRI) {
      if (body.length !== 2) return "STRUCTURE";
    } else if (marker === BASELINE || marker === PROGRESSIVE) {
      if (components) return "STRUCTURE";
      components = frameComponents(body);
      if (!components) return "STRUCTURE";
      const height = body[1]! * 256 + body[2]!;
      const width = body[3]! * 256 + body[4]!;
      if (width !== CUSTOM_IMAGE_SIDE || height !== CUSTOM_IMAGE_SIDE) {
        return "DIMENSIONS";
      }
    } else if (marker === SOS) {
      if (!components || !isScanHeader(body, components)) return "STRUCTURE";
      scans += 1;
      const end = scanDataEnd(bytes, at);
      if (end === at || scans > MAX_SCANS) return "STRUCTURE";
      at = end;
    } else {
      return "STRUCTURE";
    }
  }
}

/**
 * The JPEG without comments and application segments, which browsers may add
 * when they encode. Bytes that cannot be followed are returned as they are;
 * the check above refuses them.
 */
export function withoutJpegMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0xff || bytes[1] !== SOI) return bytes;
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let at = 2;
  while (!(bytes[at] === 0xff && bytes[at + 1] === EOI)) {
    const segment = segmentAt(bytes, at);
    if (!segment) return bytes;
    const { marker, start, body } = segment;
    at = marker === SOS ? scanDataEnd(bytes, segment.end) : segment.end;
    const isMetadata = marker === COM ||
      (marker >= APP0 && marker <= 0xef &&
        !(marker === APP0 && start === 2 && isPlainJfif(body)));
    if (!isMetadata) parts.push(bytes.subarray(start, at));
  }
  parts.push(bytes.subarray(at));
  const result = new Uint8Array(
    parts.reduce((sum, { length }) => sum + length, 0)
  );
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

const ROUND_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5,
  0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
  0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
  0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function rotateRight(value: number, count: number): number {
  return (value >>> count) | (value << (32 - count));
}

/**
 * The SHA-256 that names an image. `crypto.subtle` does not exist on plain
 * http pages, such as a game served in the local network, and one image takes
 * about a millisecond, so this is used everywhere.
 */
export function customImageId(bytes: Uint8Array): string {
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const data = new DataView(padded.buffer);
  data.setUint32(padded.length - 8, Math.floor(bytes.length / 2 ** 29));
  data.setUint32(padded.length - 4, (bytes.length * 8) >>> 0);
  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);
  const words = new Uint32Array(64);
  for (let block = 0; block < padded.length; block += 64) {
    for (let index = 0; index < 16; index += 1) {
      words[index] = data.getUint32(block + index * 4);
    }
    for (let index = 16; index < 64; index += 1) {
      const near = words[index - 15]!;
      const far = words[index - 2]!;
      words[index] = words[index - 16]! + words[index - 7]! +
        (rotateRight(near, 7) ^ rotateRight(near, 18) ^ (near >>> 3)) +
        (rotateRight(far, 17) ^ rotateRight(far, 19) ^ (far >>> 10));
    }
    let [a, b, c, d, e, f, g, h] = hash as unknown as [
      number, number, number, number, number, number, number, number
    ];
    for (let index = 0; index < 64; index += 1) {
      const first = (h +
        (rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)) +
        ((e & f) ^ (~e & g)) + ROUND_CONSTANTS[index]! + words[index]!) | 0;
      const second = ((rotateRight(a, 2) ^ rotateRight(a, 13) ^
        rotateRight(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + first) | 0;
      d = c;
      c = b;
      b = a;
      a = (first + second) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((value, index) => {
      hash[index] = hash[index]! + value;
    });
  }
  return [...hash].map((word) => word.toString(16).padStart(8, "0")).join("");
}
