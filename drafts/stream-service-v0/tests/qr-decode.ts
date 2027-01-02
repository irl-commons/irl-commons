/**
 * A QR module-matrix decoder for tests, written separately from src/qr.ts:
 * its own function-pattern map (from the ISO alignment table, not a formula),
 * its own GF(256) log tables, its own mask formulas in the standard's i/j
 * notation, and a Reed-Solomon syndrome check on every block. Only the
 * block-structure tables are shared; tests/qr.test.ts checks those against
 * the standard's byte capacities.
 */
import { ECC_CODEWORDS_PER_BLOCK, NUM_ERROR_CORRECTION_BLOCKS } from "../src/qr.ts";

/** ISO/IEC 18004 Annex E: alignment pattern centre coordinates per version. */
export const ALIGNMENT_TABLE: readonly (readonly number[])[] = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
  [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78],
  [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90], [6, 28, 50, 72, 94], [6, 26, 50, 74, 98], [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106], [6, 32, 58, 84, 110], [6, 30, 58, 86, 114], [6, 34, 62, 90, 118], [6, 26, 50, 74, 98, 122],
  [6, 30, 54, 78, 102, 126], [6, 26, 52, 78, 104, 130], [6, 30, 56, 82, 108, 134], [6, 34, 60, 86, 112, 138],
  [6, 30, 58, 86, 114, 142], [6, 34, 62, 90, 118, 146], [6, 30, 54, 78, 102, 126, 150], [6, 24, 50, 76, 102, 128, 154],
  [6, 28, 54, 80, 106, 132, 158], [6, 32, 58, 84, 110, 136, 162], [6, 26, 54, 82, 110, 138, 166], [6, 30, 58, 86, 114, 142, 170],
];

const EXP = new Array<number>(512);
const LOG = new Array<number>(256).fill(0);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
}
const mul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

/** Polynomial remainder in GF(2) for BCH codes. */
function bchRemainder(value: number, gen: number, genDegree: number, totalBits: number): number {
  let v = value;
  for (let i = totalBits - 1; i >= genDegree; i -= 1) if ((v >>> i) & 1) v ^= gen << (i - genDegree);
  return v;
}

function isFunction(ver: number, x: number, y: number): boolean {
  const size = ver * 4 + 17;
  if (x <= 8 && y <= 8) return true;
  if (x >= size - 8 && y <= 8) return true;
  if (x <= 8 && y >= size - 8) return true;
  if (x === 6 || y === 6) return true;
  const al = ALIGNMENT_TABLE[ver];
  for (const cy of al) {
    for (const cx of al) {
      const corner = (cx === 6 && cy === 6) || (cx === 6 && cy === al[al.length - 1]) || (cx === al[al.length - 1] && cy === 6);
      if (!corner && Math.abs(x - cx) <= 2 && Math.abs(y - cy) <= 2) return true;
    }
  }
  if (ver >= 7) {
    if (x >= size - 11 && x <= size - 9 && y <= 5) return true;
    if (y >= size - 11 && y <= size - 9 && x <= 5) return true;
  }
  return false;
}

function maskAt(mask: number, i: number, j: number): boolean {
  // i = row, j = column, as in the standard's table of mask conditions.
  switch (mask) {
    case 0b000: return (i + j) % 2 === 0;
    case 0b001: return i % 2 === 0;
    case 0b010: return j % 3 === 0;
    case 0b011: return (i + j) % 3 === 0;
    case 0b100: return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0;
    case 0b101: return ((i * j) % 2) + ((i * j) % 3) === 0;
    case 0b110: return (((i * j) % 2) + ((i * j) % 3)) % 2 === 0;
    default: return (((i + j) % 2) + ((i * j) % 3)) % 2 === 0;
  }
}

export interface Decoded {
  readonly text: string;
  readonly bytes: Uint8Array;
  readonly version: number;
  readonly ecc: "L" | "M" | "Q" | "H";
  readonly mask: number;
}

export function decodeMatrix(m: readonly (readonly boolean[])[]): Decoded {
  const size = m.length;
  const ver = (size - 17) / 4;
  if (!Number.isInteger(ver) || ver < 1 || ver > 40) throw new Error(`bad size ${size}`);
  const at = (x: number, y: number) => (m[y][x] ? 1 : 0);

  // Finder patterns: dark 7x7 ring, light ring, dark 3x3 core.
  for (const [fx, fy] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
    for (let dy = 0; dy < 7; dy += 1) {
      for (let dx = 0; dx < 7; dx += 1) {
        const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
        if (at(fx + dx, fy + dy) !== (ring === 2 ? 0 : 1)) throw new Error("finder pattern damaged");
      }
    }
  }
  for (let i = 8; i < size - 8; i += 1) {
    if (at(i, 6) !== (i % 2 === 0 ? 1 : 0) || at(6, i) !== (i % 2 === 0 ? 1 : 0)) throw new Error("timing pattern damaged");
  }
  if (at(8, size - 8) !== 1) throw new Error("dark module missing");

  // Format information, both copies, BCH(15,5) with generator 0x537 and mask 0x5412.
  let f1 = 0;
  let f2 = 0;
  const p1: [number, number][] = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  p1.forEach(([x, y], i) => (f1 |= at(x, y) << i));
  for (let i = 0; i < 8; i += 1) f2 |= at(size - 1 - i, 8) << i;
  for (let i = 8; i < 15; i += 1) f2 |= at(8, size - 15 + i) << i;
  if (f1 !== f2) throw new Error("format copies disagree");
  const fmt = f1 ^ 0x5412;
  if (bchRemainder(fmt, 0x537, 10, 15) !== 0) throw new Error("format information fails its BCH check");
  const eccBits = (fmt >>> 13) & 3;
  const ecc = (["M", "L", "H", "Q"] as const)[eccBits];
  const mask = (fmt >>> 10) & 7;

  if (ver >= 7) {
    let v1 = 0;
    let v2 = 0;
    for (let i = 0; i < 18; i += 1) {
      v1 |= at(size - 11 + (i % 3), Math.floor(i / 3)) << i;
      v2 |= at(Math.floor(i / 3), size - 11 + (i % 3)) << i;
    }
    if (v1 !== v2) throw new Error("version copies disagree");
    if (v1 >>> 12 !== ver || bchRemainder(v1, 0x1f25, 12, 18) !== 0) throw new Error("version information fails its BCH check");
  }

  // Data modules in placement order: two-column strips from the right, alternating up and down, skipping column 6.
  const bits: number[] = [];
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1;
    for (let k = 0; k < size; k += 1) {
      const y = upward ? size - 1 - k : k;
      for (const x of [right, right - 1]) {
        if (isFunction(ver, x, y)) continue;
        bits.push(at(x, y) ^ (maskAt(mask, y, x) ? 1 : 0));
      }
    }
    upward = !upward;
  }
  const total = Math.floor(bits.length / 8);
  const codewords: number[] = [];
  for (let i = 0; i < total; i += 1) codewords.push(bits.slice(i * 8, i * 8 + 8).reduce((a, b) => (a << 1) | b, 0));

  // De-interleave into blocks and check each block's Reed-Solomon syndromes.
  const e = { L: 0, M: 1, Q: 2, H: 3 }[ecc];
  const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[e][ver];
  const ecLen = ECC_CODEWORDS_PER_BLOCK[e][ver];
  const longBlocks = total % numBlocks;
  const shortData = Math.floor(total / numBlocks) - ecLen;
  const blocks: number[][] = Array.from({ length: numBlocks }, () => []);
  let idx = 0;
  for (let i = 0; i <= shortData; i += 1) {
    for (let b = 0; b < numBlocks; b += 1) {
      const dataLen = shortData + (b >= numBlocks - longBlocks ? 1 : 0);
      if (i < dataLen) blocks[b].push(codewords[idx++]);
    }
  }
  const dataPart = blocks.map((b) => b.slice());
  for (let i = 0; i < ecLen; i += 1) for (let b = 0; b < numBlocks; b += 1) blocks[b].push(codewords[idx++]);
  if (idx !== total) throw new Error(`used ${idx} of ${total} codewords`);
  for (const [bi, block] of blocks.entries()) {
    for (let k = 0; k < ecLen; k += 1) {
      let s = 0;
      for (const c of block) s = mul(s, EXP[k]) ^ c;
      if (s !== 0) throw new Error(`block ${bi} syndrome ${k} is ${s}`);
    }
  }

  // Byte-mode segment.
  const stream = dataPart.flat();
  const dbits: number[] = [];
  for (const c of stream) for (let i = 7; i >= 0; i -= 1) dbits.push((c >>> i) & 1);
  const read = (pos: number, n: number) => dbits.slice(pos, pos + n).reduce((a, b) => (a << 1) | b, 0);
  if (read(0, 4) !== 0b0100) throw new Error(`mode ${read(0, 4).toString(2)} is not byte mode`);
  const countBits = ver <= 9 ? 8 : 16;
  const count = read(4, countBits);
  const bytes = new Uint8Array(count);
  for (let i = 0; i < count; i += 1) bytes[i] = read(4 + countBits + i * 8, 8);
  return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), bytes, version: ver, ecc, mask };
}
