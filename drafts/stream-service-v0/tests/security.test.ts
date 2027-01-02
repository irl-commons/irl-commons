/**
 * Property-based proof of "never a stream key in any public file": hundreds of
 * random canary keys go through the forge, and none may reach the service
 * JSON, the .well-known output, the catalog files or the diagnostic export,
 * while the private outputs must still carry (and give back) the key.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { forgeLinks, FORMATS, type UserConfig } from "../src/forge.ts";
import { diagnosticExport, KEY_PLACEHOLDER } from "../src/redact.ts";
import { renderWellKnown } from "../src/discovery.ts";
import { containsKey, keyForms, looksLikeKeyToken, redactText, scanForSecrets } from "../src/secrets.ts";
import { validateService } from "../src/validate.ts";
import { roundTrip } from "../src/roundtrip.ts";
import type { ServiceDoc } from "../src/types.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const catalogFiles = readdirSync(`${ROOT}/catalog`).filter((f) => f.endsWith(".json"));
const catalogText = new Map(catalogFiles.map((f) => [f, readFileSync(`${ROOT}/catalog/${f}`, "utf8")]));
const docs: ServiceDoc[] = catalogFiles.filter((f) => f !== "index.json").map((f) => JSON.parse(catalogText.get(f)!));
const wellKnownText = readFileSync(`${ROOT}/well-known/.well-known/stream-service.json`, "utf8");

/** Deterministic PRNG (mulberry32) so a failure names a reproducible seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALPHABETS = [
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
  "abcdef0123456789",
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_",
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=",
  "ABCDEFGHJKMNPQRSTUVWXYZ23456789!$%&()*,;:@~#?/ ",
  "абвгдежзийклмнопрстуфхцчшщ0123456789äöüßéèêñ😀🔑",
];

/** A canary: 16-48 characters from one alphabet, always with a few digits and letters. */
function canary(r: () => number): string {
  const alphabet = Array.from(ALPHABETS[Math.floor(r() * ALPHABETS.length)]);
  const len = 16 + Math.floor(r() * 33);
  const cps: string[] = [];
  for (let i = 0; i < len; i += 1) cps.push(alphabet[Math.floor(r() * alphabet.length)]);
  // Splice on code points, never inside a surrogate pair.
  return [...cps.slice(0, 4), "7", ...cps.slice(4, 9), "3", ...cps.slice(9)].join("");
}

function pick<T>(r: () => number, xs: readonly T[]): T {
  return xs[Math.floor(r() * xs.length)];
}

function randomConfig(r: () => number, doc: ServiceDoc, key: string, passphrase: string): UserConfig {
  const ing = pick(r, doc.ingest);
  const regions = (doc.regions ?? []).filter((x) => !ing.regions || ing.regions.includes(x.id));
  return {
    key,
    passphrase,
    ingest: ing.id,
    region: regions.length ? pick(r, regions).id : undefined,
    host: doc.deployment === "self-hosted" ? "box.example.org" : undefined,
    name: "cam-1",
    latencyMs: 100 + Math.floor(r() * 9000),
  };
}

const RUNS = 250;

test(`${RUNS} random canary keys never reach public files, and do reach private outputs`, () => {
  const r = rng(0x5eed);
  let privateHits = 0;
  for (let run = 0; run < RUNS; run += 1) {
    const key = canary(r);
    const passphrase = `pp ${canary(r)}`.slice(0, 60);
    const doc = pick(r, docs);
    const snapshot = JSON.stringify(doc);
    const cfg = randomConfig(r, doc, key, passphrase);
    const ctx = `run ${run} ${doc.id}/${cfg.ingest} key=${JSON.stringify(key)}`;

    const forged = forgeLinks(doc, cfg);

    // 1. The published service JSON: unchanged, still valid, and key-free.
    assert.equal(JSON.stringify(doc), snapshot, `${ctx}: document changed`);
    assert.ok(validateService(doc).ok, ctx);
    for (const secret of [key, passphrase]) assert.ok(!containsKey(snapshot, secret), `${ctx}: secret in service JSON`);

    // 2. The .well-known output a provider would publish.
    if (doc.published_by === "provider") {
      const wk = renderWellKnown(doc);
      for (const secret of [key, passphrase]) assert.ok(!containsKey(wk, secret), `${ctx}: secret in .well-known output`);
    }
    for (const secret of [key, passphrase]) assert.ok(!containsKey(wellKnownText, secret), `${ctx}: secret in the .well-known fixture`);

    // 3. Catalog files (re-read from disk after forging).
    for (const f of catalogFiles) {
      const now = readFileSync(`${ROOT}/catalog/${f}`, "utf8");
      assert.equal(now, catalogText.get(f), `${ctx}: catalog/${f} changed`);
      for (const secret of [key, passphrase]) assert.ok(!containsKey(now, secret), `${ctx}: secret in catalog/${f}`);
    }

    // 4. The redaction-safe diagnostic export.
    const diag = JSON.stringify(diagnosticExport(doc, cfg));
    for (const secret of [key, passphrase]) assert.ok(!containsKey(diag, secret), `${ctx}: secret in diagnostic export`);
    if (doc.auth.key !== "none") assert.ok(diag.includes(KEY_PLACEHOLDER) || !FORMATS.some((f) => forged.links[f].ok), ctx);

    // 5. Positive control: private outputs carry the key, and the parsers give it back exactly.
    const carrying = FORMATS.filter((f) => forged.links[f].ok && containsKey((forged.links[f] as { value: string }).value, key));
    assert.ok(carrying.includes("generic"), `${ctx}: generic payload lost the key`);
    privateHits += carrying.length;
    const report = roundTrip(doc, cfg, forged);
    const bad = report.rows.filter((x) => !x.ok);
    assert.deepEqual(bad, [], `${ctx}: ${bad.map((b) => `${b.format}.${b.field}`).join(",")}`);
    assert.ok(report.rows.some((x) => x.field === "key" && x.ok), `${ctx}: no key recovered`);
  }
  assert.ok(privateHits >= RUNS * 2, `private outputs carried the key ${privateHits} times`);
});

/** Places a key-shaped value could be smuggled into a document. */
const INJECTIONS: readonly [string, (d: any, k: string) => void][] = [
  ["literal where {key} belongs", (d, k) => {
    const ing = d.ingest.find((i: any) => i.srt?.streamid?.includes("{key}"));
    if (ing) ing.srt.streamid = ing.srt.streamid.replace("{key}", k);
    else {
      const byUrl = d.ingest.find((i: any) => i.url.includes("{key}"));
      byUrl.url = byUrl.url.replace("{key}", k);
    }
  }],
  ["stream ID beside {key}", (d, k) => {
    const ing = d.ingest.find((i: any) => i.srt?.streamid);
    if (ing) ing.srt.streamid = `${ing.srt.streamid},x=${k}`;
    else d.ingest[0].url += `/${k}`;
  }],
  ["URL path", (d, k) => (d.ingest[0].url = d.ingest[0].url.replace(/(:\d+)?$/, (m: string) => `${m}/live/${k}`))],
  ["credential query parameter", (d, k) => (d.ingest[0].url += `${d.ingest[0].url.includes("?") ? "&" : "?"}stream_key=${k}`)],
  ["user info", (d, k) => (d.ingest[0].url = d.ingest[0].url.replace("://", `://user:${k}@`))],
  ["region or name label", (d, k) => (d.regions ? (d.regions[0].label = `Edge ${k}`) : (d.name = `Relay ${k}`))],
  ["docs link query", (d, k) => (d.docs = `https://docs.example.org/setup?access_token=${k}`)],
  ["get_key fragment", (d, k) => (d.auth.get_key = `https://docs.example.org/keys#token=${k}`)],
  ["stats URL", (d, k) => (d.stats ? (d.stats[0].url = d.stats[0].url.replace(/\/[^/]*$/, `/${k}`)) : (d.stats = [{ shape: "openirl", url: `https://{host}/stats/${k}` }]))],
  ["extension value", (d, k) => (d.x_acme_note = `rotate ${k} monthly`)],
  ["extension name", (d, k) => (d.x_acme_api_key = k)],
  ["unknown field", (d, k) => (d.streamKey = k)],
  ["auth note", (d, k) => (d.auth.note = `default key: ${k}`)],
  ["passphrase enum", (d, k) => {
    const ing = d.ingest.find((i: any) => i.srt);
    if (ing) ing.srt.passphrase = k;
    else d.auth.key = k;
  }],
  ["bearer header in summary", (d, k) => (d.summary = `Authorization: Bearer ${k}`)],
];

/** Key-shaped canaries: what a real stream key or token looks like. */
function keyShaped(r: () => number): string {
  const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789", "0123456789abcdef"];
  const set = Array.from(pick(r, sets));
  const len = 20 + Math.floor(r() * 21);
  let s = "";
  for (let i = 0; i < len; i += 1) s += set[Math.floor(r() * set.length)];
  return set.length > 16 ? `Kx${s.slice(2, 8)}9Qm4${s.slice(8)}` : `${s}7a`;
}

test("injected key-shaped values are rejected wherever they're put (200 random injections)", () => {
  const r = rng(0xbadc0de);
  const seen = new Map<string, number>();
  for (let run = 0; run < 200; run += 1) {
    const doc = structuredClone(pick(r, docs)) as any;
    const [where, inject] = pick(r, INJECTIONS);
    const k = keyShaped(r);
    inject(doc, k);
    const strict = validateService(doc);
    const reader = validateService(doc, { mode: "reader" });
    const ctx = `run ${run}: ${where} in ${doc.id} (${k})`;
    assert.equal(strict.ok, false, `${ctx}: producer mode accepted it`);
    assert.equal(reader.ok, false, `${ctx}: reader mode accepted it`);
    for (const e of [...strict.errors, ...reader.errors]) assert.ok(!containsKey(e.message, k), `${ctx}: message echoes the key: ${e.message}`);
    seen.set(where, (seen.get(where) ?? 0) + 1);
  }
  assert.equal(seen.size, INJECTIONS.length, `not every injection site was exercised: ${[...seen.keys()].join(", ")}`);
});

test("the secret scan has no false positives on the catalog, fixtures' valid suite or schema text", () => {
  for (const doc of docs) assert.deepEqual(scanForSecrets(doc), [], (doc as ServiceDoc).id);
  const manifest = JSON.parse(readFileSync(`${ROOT}/fixtures/manifest.json`, "utf8"));
  for (const rel of manifest.suites.valid.files) {
    assert.deepEqual(scanForSecrets(JSON.parse(readFileSync(`${ROOT}/fixtures/${rel}`, "utf8")).service), [], rel);
  }
  for (const word of ["getting-started-with-bonded-streaming-2026", "uplive.sls/live", "2026-11-23T21:03:05Z", "use1-a.relay.example.org", "SrtLiveServerStatsEndpoint", "x_acme_keyframe_hint_s"]) {
    assert.deepEqual(scanForSecrets(word), [], word);
  }
});

test("looksLikeKeyToken and redactText", () => {
  assert.equal(looksLikeKeyToken("8fK2xQ9mZ3pL7vB1nR4t"), true);
  assert.equal(looksLikeKeyToken("9f86d081884c7d659a2feaa0c55ad015"), true);
  assert.equal(looksLikeKeyToken("openirlsrtlareceiver"), false);
  assert.equal(looksLikeKeyToken("abc123"), false);
  const text = "rtmp://u:hunter22@h/live?token=s3cr3tValue&x=1 and 8fK2xQ9mZ3pL7vB1nR4t and Bearer abcdefgh12345678";
  const red = redactText(text);
  for (const s of ["hunter22", "s3cr3tValue", "8fK2xQ9mZ3pL7vB1nR4t", "abcdefgh12345678"]) assert.ok(!red.includes(s), red);
  assert.match(red, /&x=1/);
});

test("keyForms covers the spellings a key takes in output", () => {
  const k = "a b/c+d";
  const forms = keyForms(k);
  for (const f of ["a b/c+d", "a%20b%2Fc%2Bd", "a%2520b%252Fc%252Bd", "a+b%2Fc%2Bd"]) assert.ok(forms.includes(f), f);
  assert.ok(containsKey("x=a%2520b%252Fc%252Bd", k), "double-encoded (as inside a moblin:// URL)");
});

test("audit regressions: braced secrets, mid-string userinfo, segmented/prefixed keys, PEM redaction, secret property names", () => {
  const base = structuredClone(docs.find((d) => d.id === "example-srt-cloud")!) as any;
  const cases: [string, (d: any) => void, string][] = [
    ["braced high-entropy in note", (d) => { d.auth.note = "Key: {8fK2xQ9mZ3pL7vB1nR4t}"; }, "8fK2xQ9mZ3pL7vB1nR4t"],
    ["braced UUID in summary", (d) => { d.summary = "Id {550e8400-e29b-41d4-9716-446655440000}"; }, "550e8400-e29b-41d4-9716-446655440000"],
    ["braced cred param in docs", (d) => { d.docs = "https://docs.srtcloud.example.org/ingest?token={mySecretToken99}"; }, "mySecretToken99"],
    ["mid-string userinfo in note", (d) => { d.auth.note = "Use rtmp://alice:hunter22@relay.example.org/live"; }, "hunter22"],
    ["bare stream_key= in note", (d) => { d.auth.note = "stream_key=abc12345"; }, "abc12345"],
    ["segmented 4-4-4-4-4 key", (d) => { d.auth.note = "Paste 7f3a-9k2m-p4q8-x1v6-w9z2"; }, "7f3a-9k2m-p4q8-x1v6-w9z2"],
    ["prefixed live_ key", (d) => { d.auth.note = "live_987654321_AbCdEfGhIjKlMnOpQrSt"; }, "live_987654321_AbCdEfGhIjKlMnOpQrSt"],
    ["secret inside property name", (d) => { d.x_acme_key_8fK2xQ9mZ3pL7vB1nR4t = "x"; }, "8fK2xQ9mZ3pL7vB1nR4t"],
  ];
  for (const [label, mutate, secret] of cases) {
    const doc = structuredClone(base);
    mutate(doc);
    const strict = validateService(doc);
    const reader = validateService(doc, { mode: "reader" });
    assert.equal(strict.ok, false, `${label}: strict accepted`);
    assert.equal(reader.ok, false, `${label}: reader accepted`);
    for (const e of [...strict.errors, ...reader.errors]) {
      assert.ok(!e.message.includes(secret), `${label}: message echoed secret: ${e.message}`);
    }
  }
  const pem = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0B\n-----END PRIVATE KEY-----";
  const redactedPem = redactText(`leaked ${pem} end`);
  assert.ok(!redactedPem.includes("MIIEvQIBADANBgkqhkiG9w0B"), redactedPem);
  assert.ok(!redactedPem.includes("BEGIN PRIVATE KEY"), redactedPem);
  assert.ok(!redactText("use 7f3a-9k2m-p4q8-x1v6-w9z2 and live_987654321_AbCdEfGhIjKlMnOpQrSt").includes("7f3a-9k2m"));
  assert.ok(!redactText("use 7f3a-9k2m-p4q8-x1v6-w9z2 and live_987654321_AbCdEfGhIjKlMnOpQrSt").includes("AbCdEfGhIjKlMnOpQrSt"));
  // Plain English "key=value" in prose stays allowed without false positives.
  assert.deepEqual(scanForSecrets("Uses #!:: key=value pairs"), []);
});
