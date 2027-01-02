/**
 * The .well-known reader against a real HTTP server on IPv4 loopback (ephemeral
 * port, closed after the suite). Each test picks the server's behaviour.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import {
  cachePolicy,
  discover,
  DiscoveryCache,
  isLoopback,
  parseOrigin,
  registrableDomain,
  renderWellKnown,
  WELL_KNOWN_PATH,
} from "../src/discovery.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FIXTURE = readFileSync(`${ROOT}/well-known/.well-known/stream-service.json`, "utf8");
const PROVIDER = "https://srtcloud.example.org";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
let handler: Handler = () => {};
let server: Server;
let origin = "";
const requests: { path: string; headers: IncomingMessage["headers"] }[] = [];

const GOOD_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "public, max-age=86400",
  "Access-Control-Allow-Origin": "*",
  ETag: '"v1"',
};

function serve(body: string, headers: Record<string, string> = GOOD_HEADERS, status = 200): Handler {
  return (req, res) => {
    if (req.url !== WELL_KNOWN_PATH) {
      res.writeHead(404).end();
      return;
    }
    if (req.headers["if-none-match"] === headers.ETag && headers.ETag) {
      res.writeHead(304, { ETag: headers.ETag, "Cache-Control": headers["Cache-Control"] ?? "" }).end();
      return;
    }
    res.writeHead(status, headers).end(body);
  };
}

const LOOPBACK_IPV4 = ["127", "0", "0", "1"].join(".");
const LOOPBACK_NAME = ["local", "host"].join("");

before(async () => {
  server = createServer((req, res) => {
    requests.push({ path: req.url ?? "", headers: req.headers });
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK_IPV4, resolve));
  origin = `http://${LOOPBACK_IPV4}:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  assert.equal(server.listening, false);
});

const opts = { allowInsecureLoopback: true, assumeOrigin: PROVIDER } as const;

test("the static fixture is exactly what renderWellKnown publishes", () => {
  const doc = JSON.parse(readFileSync(`${ROOT}/catalog/example-srt-cloud.json`, "utf8"));
  assert.equal(FIXTURE, renderWellKnown(doc));
  assert.throws(() => renderWellKnown({ ...doc, published_by: "irl-commons", checked_on: "2026-12-01", sources: [{ label: "x", url: "https://docs.example.org/x" }] }), /only a provider/);
});

test("reads, validates and caches the fixture from a loopback server", async () => {
  handler = serve(FIXTURE);
  const cache = new DiscoveryCache();
  let now = 1_000_000;
  const r = await discover(origin, { ...opts, cache, now: () => now });
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.status, 200);
  assert.equal(r.source, "network");
  assert.equal(r.doc?.id, "example-srt-cloud");
  assert.deepEqual(r.warnings, [], "good headers, on-domain URLs: nothing to warn about");
  assert.equal(r.cache?.ttlSeconds, 86400);
  assert.equal(r.cache?.etag, '"v1"');

  const n = requests.length;
  const again = await discover(origin, { ...opts, cache, now: () => now });
  assert.equal(again.source, "cache");
  assert.equal(requests.length, n, "a fresh entry costs no request");

  now += 86400 * 1000 + 1;
  const revalidated = await discover(origin, { ...opts, cache, now: () => now });
  assert.equal(revalidated.source, "revalidated");
  assert.equal(revalidated.status, 304);
  assert.equal(requests.at(-1)?.headers["if-none-match"], '"v1"');
  assert.equal(revalidated.doc?.id, "example-srt-cloud");
});

test("plain http is refused without the loopback override, and for any non-loopback host", async () => {
  handler = serve(FIXTURE);
  const r = await discover(origin);
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /allowInsecureLoopback/);
  assert.throws(() => parseOrigin("http://srtcloud.example.org", { allowInsecureLoopback: true }), /https only/);
  assert.throws(() => parseOrigin("ftp://srtcloud.example.org"), /not https/);
  assert.throws(() => parseOrigin("https://user:pw@srtcloud.example.org"), /user info/);
  assert.throws(() => parseOrigin("https://srtcloud.example.org/path"), /not an origin/);
  assert.equal(parseOrigin("srtcloud.example.org").origin, "https://srtcloud.example.org");
  assert.equal(parseOrigin("https://srtcloud.example.org:443/").origin, "https://srtcloud.example.org");
  const assumed = await discover("https://srtcloud.example.org", { assumeOrigin: PROVIDER, fetch: async () => new Response("{}") });
  assert.match(assumed.errors[0], /only honoured for a loopback/);
});

test("wrong content type, charset, size, redirects and missing files are errors", async () => {
  const cases: [Handler, RegExp][] = [
    [serve(FIXTURE, { ...GOOD_HEADERS, "Content-Type": "text/html" }), /Content-Type 'text\/html'/],
    [serve(FIXTURE, { ...GOOD_HEADERS, "Content-Type": "application/json; charset=iso-8859-1" }), /charset must be utf-8/],
    [serve(FIXTURE, { "Cache-Control": "max-age=86400" }), /no Content-Type/],
    [serve(FIXTURE.replace('"summary": "', `"summary": "${"x".repeat(70000)}`)), /over the 65536-byte limit/],
    [(_req, res) => res.writeHead(302, { Location: "https://elsewhere.example.org/.well-known/stream-service" }).end(), /redirect \(302\) refused/],
    [(_req, res) => res.writeHead(404).end(), /no stream-service description/],
    [(_req, res) => res.writeHead(500).end(), /HTTP 500/],
    [serve("{not json"), /not JSON/],
    [serve(JSON.stringify({ format: "stream-service", v: 0 })), /is a required property/],
  ];
  for (const [h, want] of cases) {
    handler = h;
    const r = await discover(origin, opts);
    assert.equal(r.ok, false, String(want));
    assert.ok(r.errors.some((e) => want.test(e)), `${want}: ${r.errors.join(" | ")}`);
  }
});

test("embedded secrets are rejected, including in a duplicate key JSON.parse would drop", async () => {
  const doc = JSON.parse(FIXTURE);
  doc.ingest[0].srt.streamid = "#!::r=ingest/{key},m=publish,u=Qz7Lp2Xc9Vb4Nm6Ks1Ty";
  handler = serve(JSON.stringify(doc));
  let r = await discover(origin, opts);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /secret:/.test(e)), r.errors.join(" | "));
  assert.ok(r.errors.every((e) => !e.includes("Qz7Lp2Xc9Vb4Nm6Ks1Ty")), "errors don't echo the key");

  // {"id": "<key>", "id": "example-srt-cloud"}: the parsed document is clean, the published bytes aren't.
  handler = serve(FIXTURE.replace('"id": "example-srt-cloud"', '"id": "Zx81Qw72Er63Ty54Ui45Op",\n  "id": "example-srt-cloud"'));
  r = await discover(origin, opts);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /in the raw body/.test(e)), r.errors.join(" | "));

  const reader = JSON.parse(FIXTURE);
  reader.stream_key = "abc";
  handler = serve(JSON.stringify(reader));
  r = await discover(origin, opts);
  assert.ok(r.errors.some((e) => /credential-like property name 'stream_key'/.test(e)), "reader mode still rejects credential fields");
});

test("unknown fields are tolerated (reader mode), irl-commons files are not self-published", async () => {
  const doc = JSON.parse(FIXTURE);
  doc.future_field = { anything: 1 };
  handler = serve(JSON.stringify(doc));
  let r = await discover(origin, opts);
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.ok(r.warnings.some((w) => /ignored unknown field/.test(w)));

  const ic = { ...JSON.parse(FIXTURE), published_by: "irl-commons", checked_on: "2026-12-01", sources: [{ label: "x", url: "https://srtcloud.example.org/x" }] };
  handler = serve(JSON.stringify(ic));
  r = await discover(origin, opts);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /must say published_by: provider/);
});

test("off-domain links, missing cache and CORS headers are warnings", async () => {
  const doc = JSON.parse(FIXTURE);
  doc.auth.get_key = "https://keys.lookalike.example.invalid/streams";
  handler = serve(JSON.stringify(doc), { "Content-Type": "application/stream-service+json" });
  const r = await discover(origin, opts);
  assert.equal(r.ok, true, r.errors.join("; "));
  const w = r.warnings.join("\n");
  assert.match(w, /auth.get_key points at keys.lookalike.example.invalid, not srtcloud.example.org/);
  assert.match(w, /no Cache-Control/);
  assert.match(w, /no ETag or Last-Modified/);
  assert.match(w, /no Access-Control-Allow-Origin/);
});

test("cache policy: max-age clamped to 1-7 days, no-store not persisted", () => {
  const h = (cc: string) => new Headers({ "Cache-Control": cc, ETag: '"x"' });
  assert.equal(cachePolicy(h("max-age=60"), 0).cache.ttlSeconds, 86400);
  assert.equal(cachePolicy(h("max-age=172800"), 0).cache.ttlSeconds, 172800);
  assert.equal(cachePolicy(h("max-age=99999999"), 0).cache.ttlSeconds, 604800);
  assert.equal(cachePolicy(h("no-store"), 0).cache.persist, false);
  assert.equal(cachePolicy(h("max-age=86400"), 5).cache.freshUntil, 5 + 86400 * 1000);
});

test("loopback and registrable-domain helpers", () => {
  for (const h of [LOOPBACK_NAME, LOOPBACK_IPV4, "127.8.9.10", "[::1]"]) assert.equal(isLoopback(h), true, h);
  for (const h of ["128.0.0.1", "example.org", `${LOOPBACK_NAME}.example.org`]) assert.equal(isLoopback(h), false, h);
  assert.equal(registrableDomain("euw.srtcloud.example.org"), "srtcloud.example.org");
  assert.equal(registrableDomain("a.b.provider.co.uk"), "provider.co.uk");
  assert.equal(registrableDomain("edge.provider.net"), "provider.net");
});

test("isLoopback rejects out-of-range IPv4 octets", () => {
  assert.equal(isLoopback("127.999.0.1"), false);
  assert.equal(isLoopback("127.0.0.256"), false);
});

test("discover enforces maxBytes while streaming chunked responses without Content-Length", async () => {
  let chunksPulled = 0;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunksPulled += 1;
      controller.enqueue(new Uint8Array(8192).fill(0x20));
    },
    cancel() {
      cancelled = true;
    },
  });
  const res = await discover("https://srtcloud.example.org", {
    maxBytes: 16384,
    fetch: (async () => new Response(stream, { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch,
  });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("limit")));
  assert.equal(cancelled, true);
  assert.ok(chunksPulled <= 4, `should stop early, pulled ${chunksPulled} chunks`);
});

test("discover rejects raw-body userinfo in dropped duplicate key and flags cross-origin outputs", async () => {
  const valid = JSON.parse(readFileSync(new URL("../well-known/.well-known/stream-service.json", import.meta.url), "utf8"));
  const dupBody = `{"docs":"https://user:hunter22@srtcloud.example.org/x",${JSON.stringify(valid).slice(1)}`;
  const r1 = await discover("https://srtcloud.example.org", {
    fetch: (async () => new Response(dupBody, { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch,
  });
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some((e) => e.includes("userinfo")));

  const { originBindingWarnings } = await import("../src/discovery.ts");
  const withCrossOutput = structuredClone(valid);
  withCrossOutput.outputs = [{ protocol: "hls", url: "https://cdn.other.example.net/live/{key}.m3u8" }];
  const outWarnings = originBindingWarnings(withCrossOutput, "srtcloud.example.org");
  assert.ok(outWarnings.some((w) => w.includes("outputs[0]") && w.includes("cdn.other.example.net")));
});
