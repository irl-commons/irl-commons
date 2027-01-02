import { test } from "node:test";
import assert from "node:assert/strict";
import {
  alignmentPositions,
  byteCapacity,
  dataCodewords,
  encodeBytes,
  encodeText,
  formatBits,
  rsDivisor,
  rsRemainder,
  toSvg,
  versionBits,
  QrError,
  type Ecc,
} from "../src/qr.ts";
import { ALIGNMENT_TABLE, decodeMatrix } from "./qr-decode.ts";

test("known answer: Reed-Solomon codewords for the 1-M 'HELLO WORLD' example", () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(rsRemainder(data, rsDivisor(10)), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test("known answer: format and version information strings", () => {
  assert.equal(formatBits("L", 0).toString(2).padStart(15, "0"), "111011111000100");
  assert.equal(formatBits("M", 0).toString(2).padStart(15, "0"), "101010000010010");
  assert.equal(formatBits("Q", 0).toString(2).padStart(15, "0"), "011010101011111");
  assert.equal(formatBits("H", 0).toString(2).padStart(15, "0"), "001011010001001");
  assert.equal(versionBits(7).toString(2).padStart(18, "0"), "000111110010010100");
  assert.equal(versionBits(8).toString(2).padStart(18, "0"), "001000010110111100");
});

test("known answer: byte-mode capacities from the standard's table", () => {
  const table: [number, Ecc, number][] = [
    [1, "L", 17], [1, "M", 14], [1, "Q", 11], [1, "H", 7],
    [2, "L", 32], [2, "M", 26], [2, "Q", 20], [2, "H", 14],
    [5, "L", 106], [5, "M", 84], [5, "Q", 60], [5, "H", 44],
    [10, "L", 271], [10, "M", 213], [10, "Q", 151], [10, "H", 119],
    [40, "L", 2953], [40, "M", 2331], [40, "Q", 1663], [40, "H", 1273],
  ];
  for (const [v, e, n] of table) assert.equal(byteCapacity(v, e), n, `${v}-${e}`);
  assert.equal(dataCodewords(40, "L"), 2956);
  assert.equal(dataCodewords(1, "H"), 9);
});

test("alignment positions match the standard's table for all 40 versions", () => {
  for (let v = 1; v <= 40; v += 1) assert.deepEqual(alignmentPositions(v), [...ALIGNMENT_TABLE[v]], `version ${v}`);
});

test("every version and level decodes with the independent decoder", () => {
  let n = 0;
  for (let v = 1; v <= 40; v += 1) {
    for (const ecc of ["L", "M", "Q", "H"] as Ecc[]) {
      const len = byteCapacity(v, ecc);
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i += 1) bytes[i] = (i * 31 + v * 7) & 0x7f;
      const qr = encodeBytes(bytes, ecc, { mask: (v + n) % 8, boostEcc: false });
      assert.equal(qr.version, v);
      const d = decodeMatrix(qr.modules);
      assert.deepEqual([d.version, d.ecc, d.mask], [v, ecc, qr.mask]);
      assert.deepEqual(d.bytes, bytes, `${v}-${ecc}`);
      n += 1;
    }
  }
  assert.equal(n, 160);
});

test("forged links decode back exactly, with the automatic mask", () => {
  const samples = [
    'moblin://?{"streams":[{"name":"Example%20SRT%20Cloud","url":"srt://euw.srtcloud.example.org:9000?streamid=%2523!%253A%253Ar%253Dingest%252Fk","selected":true}]}',
    "larix://set/v1?conn[][url]=srtla%3A%2F%2Feu.test-relay.example.invalid%3A5000&conn[][name]=Test",
    "srt://h.example.org:4001?streamid=live_ключ-🔑",
    "x",
    "a".repeat(1200),
  ];
  for (const s of samples) {
    const qr = encodeText(s, "M");
    assert.equal(decodeMatrix(qr.modules).text, s);
  }
});

test("too much data is an error, not a broken code", () => {
  assert.throws(() => encodeBytes(new Uint8Array(2954), "L"), QrError);
});

test("ECC is raised when it fits in the same version", () => {
  const qr = encodeText("short", "L");
  assert.equal(qr.version, 1);
  assert.equal(qr.ecc, "H");
});

test("SVG: one square per dark module, white quiet zone, nothing external", () => {
  const qr = encodeText("srt://h.example.org:4001?streamid=live_x", "M");
  const svg = toSvg(qr, { title: 'QR <code> & "link"' });
  const dark = qr.modules.flat().filter(Boolean).length;
  assert.equal(svg.match(/h1v1h-1z/g)?.length, dark);
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 (\d+) \1"/);
  assert.match(svg, /<title>QR &#60;code&#62; &#38; &#34;link&#34;<\/title>/);
  assert.ok(!/href|url\(|<script|style=/.test(svg));
});
