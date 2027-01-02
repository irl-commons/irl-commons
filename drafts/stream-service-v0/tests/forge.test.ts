import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { forgeLinks, ForgeError, FORMATS, NOALBS_TYPES, buildSrtUrl } from "../src/forge.ts";
import { encodeMoblinQuery, MOBLIN_KNOWN_KEYS } from "../src/moblin.ts";
import { parseMoblinLink, parseNoalbsStanza, percentDecode } from "../src/parsers.ts";
import type { ServiceDoc } from "../src/types.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const load = (id: string): ServiceDoc => JSON.parse(readFileSync(`${ROOT}/catalog/${id}.json`, "utf8"));
const KEY = "Ab3dE5fG7hJ9kL1m";

test("SRT URL for an encrypted #!:: ingest (golden)", () => {
  const r = forgeLinks(load("example-srt-cloud"), { key: KEY, passphrase: "correct horse battery", region: "eu-west", ingest: "srt" });
  assert.ok(r.links.srt.ok);
  assert.equal(
    r.links.srt.value,
    "srt://euw.srtcloud.example.org:9000?streamid=%23!%3A%3Ar%3Dingest%2FAb3dE5fG7hJ9kL1m%2Cm%3Dpublish&passphrase=correct%20horse%20battery&pbkeylen=32",
  );
  assert.equal(r.streamid, "#!::r=ingest/Ab3dE5fG7hJ9kL1m,m=publish");
  assert.equal(r.latencyMs, 1200);
});

test("Moblin link: creator's encoding and MoblinSettingsUrl shape (golden)", () => {
  const r = forgeLinks(load("community-test-relay"), { key: KEY, ingest: "srt", label: "Test relay SRT" });
  assert.ok(r.links.moblin.ok);
  assert.equal(
    r.links.moblin.value,
    'moblin://?{"streams":[{"name":"Test%20relay%20SRT","url":"srt://eu.test-relay.example.invalid:4001?streamid=live_Ab3dE5fG7hJ9kL1m",' +
      '"selected":true,"srt":{"latency":1500,"adaptiveBitrateEnabled":true,"dnsLookupStrategy":"System"}}]}',
  );
});

test("Moblin JSON stays inside the Codable shape Moblin reads", () => {
  for (const [id, ingests] of [["example-srt-cloud", ["srt", "srtla"]], ["selfhost-mediamtx", ["srt", "rtmp", "whip"]], ["example-rist-fallback", ["rist", "rtmps", "rtmp"]]] as const) {
    for (const ingest of ingests) {
      const r = forgeLinks(load(id), { key: KEY, passphrase: "correct horse battery", host: "box.example.org", ingest });
      assert.ok(r.links.moblin.ok, `${id}/${ingest}`);
      const json = JSON.parse(percentDecode(r.links.moblin.value.slice("moblin://?".length)));
      for (const k of Object.keys(json)) assert.ok((MOBLIN_KNOWN_KEYS.settings as readonly string[]).includes(k), k);
      for (const s of json.streams) {
        for (const k of Object.keys(s)) assert.ok((MOBLIN_KNOWN_KEYS.stream as readonly string[]).includes(k), k);
        for (const k of Object.keys(s.video ?? {})) assert.ok((MOBLIN_KNOWN_KEYS.video as readonly string[]).includes(k), k);
        for (const k of Object.keys(s.srt ?? {})) assert.ok((MOBLIN_KNOWN_KEYS.srt as readonly string[]).includes(k), k);
        assert.equal(typeof s.name, "string");
        assert.equal(typeof s.url, "string");
      }
      assert.deepEqual(parseMoblinLink(r.links.moblin.value).ignored, []);
    }
  }
});

test("Moblin encoding: urlQueryAllowed plus literal { } [ ] \", reversible, no '#' or space", () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pool = Array.from('abcXYZ019 -._~!$&\'()*+,;=:@/?#[]{}"%\\<>^`|äé€😀\n\t');
  for (let i = 0; i < 500; i += 1) {
    let s = "";
    for (let j = 0; j < 1 + Math.floor(rnd() * 40); j += 1) s += pool[Math.floor(rnd() * pool.length)];
    const json = JSON.stringify({ streams: [{ name: s, url: `srt://h.example.org:1?streamid=${encodeURIComponent(s)}` }] });
    const enc = encodeMoblinQuery(json);
    assert.equal(percentDecode(enc), json);
    assert.match(enc, /^(?:[A-Za-z0-9\-._~!$&'()*+,;=:@/?{}[\]"]|%[0-9A-F]{2})*$/);
    assert.ok(!enc.includes("#") && !enc.includes(" "));
  }
});

test("Larix Grove link carries the SRT options as separate conn[] fields", () => {
  const r = forgeLinks(load("example-srt-cloud"), { key: KEY, passphrase: "correct horse battery", region: "us-east", ingest: "srt" });
  assert.ok(r.links.larix.ok);
  assert.equal(
    r.links.larix.value,
    "larix://set/v1?conn[][url]=srt%3A%2F%2Fuse.srtcloud.example.org%3A9000&conn[][name]=Example%20SRT%20Cloud%20%C2%B7%20US%20East%20(Virginia)%20%C2%B7%20SRT" +
      "&conn[][overwrite]=on&conn[][srtmode]=c&conn[][srtlatency]=1200&conn[][srtstreamid]=%23!%3A%3Ar%3Dingest%2FAb3dE5fG7hJ9kL1m%2Cm%3Dpublish" +
      "&conn[][srtpass]=correct%20horse%20battery&conn[][srtpbkl]=32",
  );
});

test("NOALBS stanza picks the first stats shape NOALBS knows, in the selected region", () => {
  const r = forgeLinks(load("example-srt-cloud"), { key: KEY, passphrase: "correct horse battery", region: "eu-west" });
  assert.ok(r.links.noalbs.ok);
  const [s] = parseNoalbsStanza(r.links.noalbs.value);
  assert.equal(s.type, "OpenIRL", "x_srtcloud_metrics is skipped: NOALBS has no parser for it");
  assert.equal(s.statsUrl, `https://euw.srtcloud.example.org/stats/play_${KEY}`);

  const sls = forgeLinks(load("selfhost-sls-srtla"), { key: "cam1", host: "203.0.113.7" });
  const [t] = parseNoalbsStanza((sls.links.noalbs as { value: string }).value);
  assert.deepEqual([t.type, t.statsUrl, t.publisher], ["SrtLiveServer", "http://203.0.113.7:8181/stats", "uplive.sls/live/cam1"]);

  const nginx = forgeLinks(load("example-rist-fallback"), { key: KEY, region: "sgp", ingest: "rtmps" });
  const [n] = parseNoalbsStanza((nginx.links.noalbs as { value: string }).value);
  assert.deepEqual([n.type, n.application, n.key], ["Nginx", "app", KEY]);

  const whip = forgeLinks(load("example-whip-edge"), { key: KEY, name: "cam1" });
  assert.equal(whip.links.noalbs.ok, false);
  assert.match((whip.links.noalbs as { reason: string }).reason, /x_whipedge_json/);
});

test("WHIP with a bearer token: only the generic payload can carry it", () => {
  const r = forgeLinks(load("example-whip-edge"), { key: KEY, name: "cam-1", region: "fra", ingest: "whip" });
  assert.equal(r.ingestUrl, "https://fra.whip-edge.example.org/v1/whip/cam-1");
  assert.ok(!r.ingestUrl.includes(KEY));
  for (const f of ["moblin", "larix", "srt", "irlwhatever"] as const) assert.equal(r.links[f].ok, false, f);
  assert.ok(r.links.generic.ok);
  assert.equal(JSON.parse(r.links.generic.value).bearer_token, KEY);
});

test("RIST with the key as pre-shared secret", () => {
  const r = forgeLinks(load("example-rist-fallback"), { key: KEY, region: "lon", ingest: "rist", latencyMs: 99999 });
  assert.equal(r.latencyMs, 5000, "clamped to the buffer range");
  assert.ok(r.warnings.some((w) => /outside 200-5000/.test(w)));
  const moblin = parseMoblinLink((r.links.moblin as { value: string }).value);
  assert.equal(moblin.streams[0].url, `rist://lon.edge.ristfall.example.invalid:6000?secret=${KEY}&aes-type=256`);
  assert.equal(r.links.larix.ok, false);
});

test("self-hosted services take the user's host; hosted ones ignore it", () => {
  const r = forgeLinks(load("selfhost-mediamtx"), { key: "studio", host: "mtx.lan.example.org", ingest: "rtmp" });
  assert.equal(r.ingestUrl, "rtmp://mtx.lan.example.org:1935/live/studio");
  const h = forgeLinks(load("community-test-relay"), { key: "abc", host: "evil.example.org" });
  assert.equal(h.host, "eu.test-relay.example.invalid");
  assert.ok(h.warnings.some((w) => /ignored host/.test(w)));
});

test("forge refuses incomplete or unsafe input", () => {
  const cloud = load("example-srt-cloud");
  assert.throws(() => forgeLinks(cloud, { passphrase: "correct horse battery" }), /needs a stream key/);
  assert.throws(() => forgeLinks(cloud, { key: KEY }), /needs an SRT passphrase/);
  assert.throws(() => forgeLinks(cloud, { key: KEY, passphrase: "short" }), /10 to 79/);
  assert.throws(() => forgeLinks(cloud, { key: KEY, passphrase: "correct horse battery", region: "us-east", ingest: "srtla" }), /not offered in region 'us-east'/);
  assert.throws(() => forgeLinks(cloud, { key: KEY, passphrase: "correct horse battery", region: "mars" }), /no region 'mars'/);
  assert.throws(() => forgeLinks(cloud, { key: "a\u0000b", passphrase: "correct horse battery" }), /control characters/);
  assert.throws(() => forgeLinks(cloud, { key: "ab\uD83D", passphrase: "correct horse battery" }), /lone surrogate/);
  const box = load("selfhost-mediamtx");
  assert.throws(() => forgeLinks(box, { key: "x" }), /self-hosted/);
  assert.throws(() => forgeLinks(box, { key: "x", host: "box.example.org:8890" }), /not a host name/);
  assert.throws(() => forgeLinks(box, { key: "x", host: "user@box.example.org" }), /not a host name/);
  assert.throws(() => forgeLinks(load("example-whip-edge"), { key: KEY, ingest: "whip" }), /needs a stream name/);
  assert.throws(() => forgeLinks({ ...cloud, v: 1 }, { key: KEY }), /invalid stream-service document/);
  assert.ok(ForgeError);
});

test("keys with reserved characters are percent-encoded, with a warning", () => {
  const r = forgeLinks(load("community-test-relay"), { key: "a/b c", ingest: "srt" });
  assert.equal(r.streamid, "live_a%2Fb%20c");
  assert.ok(r.warnings.some((w) => /percent-encodes/.test(w)));
});

test("forge never writes into the caller's document", () => {
  const doc = load("example-srt-cloud");
  const before = JSON.stringify(doc);
  forgeLinks(doc, { key: KEY, passphrase: "correct horse battery" });
  assert.equal(JSON.stringify(doc), before);
  assert.equal(Object.isFrozen(doc), false, "the caller's object is not frozen either");
});

test("buildSrtUrl latency units are explicit", () => {
  assert.equal(buildSrtUrl("srt://h.example.org:1", "x", { latency: 2000, latencyUnit: "ms" }), "srt://h.example.org:1?streamid=x&latency=2000");
  assert.equal(buildSrtUrl("srt://h.example.org:1", "x", { latency: 2000, latencyUnit: "us" }), "srt://h.example.org:1?streamid=x&latency=2000000");
  assert.equal(buildSrtUrl("srt://h.example.org:1", undefined), "srt://h.example.org:1");
});

test("every format id has a result and NOALBS types cover the schema's shapes", () => {
  const r = forgeLinks(load("community-test-relay"), { key: KEY });
  assert.deepEqual(Object.keys(r.links).sort(), [...FORMATS].sort());
  const schema = JSON.parse(readFileSync(`${ROOT}/schema/stream-service-v0.schema.json`, "utf8"));
  assert.deepEqual(Object.keys(NOALBS_TYPES).sort(), [...schema.$defs.stats.properties.shape.anyOf[0].enum].sort());
});

test("forge rejects invalid IPv4 host, control chars in name, and catches query-form {?name}", () => {
  const box = load("selfhost-mediamtx");
  assert.throws(() => forgeLinks(box, { key: KEY, host: "999.999.999.999" }), /not a host name/);
  assert.throws(() => forgeLinks(box, { key: KEY, host: "box.example.org", name: "bad\nname" }), /control characters/);
  const queryNameDoc = {
    ...box,
    ingest: [{ protocol: "whip" as const, url: "https://{host}/whip{?name}", key_in: "bearer" as const }],
  };
  assert.throws(() => forgeLinks(queryNameDoc, { key: KEY, host: "box.example.org" }), /needs a stream name/);
  assert.ok(forgeLinks(queryNameDoc, { key: KEY, host: "box.example.org", name: "cam1" }).links.generic.ok);
});
