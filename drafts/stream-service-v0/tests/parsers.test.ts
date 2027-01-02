import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ParseError,
  parseAccessControl,
  parseAny,
  parseGenericPayload,
  parseIrlwhateverLink,
  parseLarixLink,
  parseMoblinLink,
  parseNoalbsStanza,
  parseStreamUrl,
  percentDecode,
} from "../src/parsers.ts";

test("percentDecode: UTF-8, '+' kept, malformed input rejected", () => {
  assert.equal(percentDecode("a%20b+c%C3%A4%F0%9F%98%80"), "a b+cä😀");
  assert.throws(() => percentDecode("50%"), ParseError);
  assert.throws(() => percentDecode("%zz"), ParseError);
  assert.throws(() => percentDecode("%C3"), /UTF-8/);
});

test("stream URLs: SRT options split out, access-control stream IDs parsed", () => {
  const p = parseStreamUrl("srt://Relay.Example.org:9000?streamid=%23!%3A%3Ar%3Dlive%2Fk1%2Cm%3Dpublish&passphrase=pp%20pp%20pp%201&mode=caller");
  assert.equal(p.scheme, "srt");
  assert.equal(p.host, "relay.example.org");
  assert.equal(p.port, 9000);
  assert.equal(p.streamid, "#!::r=live/k1,m=publish");
  assert.deepEqual(p.accessControl, { r: "live/k1", m: "publish" });
  assert.equal(p.passphrase, "pp pp pp 1");
  assert.equal(p.base, "srt://Relay.Example.org:9000?mode=caller");
  assert.equal(parseStreamUrl("rtmps://h.example.org/app/k").port, 443);
  assert.equal(parseStreamUrl("srt://[::1]:4000").host, "[::1]");
  assert.equal(parseStreamUrl("srt://h.example.org").port, null, "SRT has no default port");
});

test("stream URLs: fragments, user info and bad ports are errors", () => {
  assert.throws(() => parseStreamUrl("srt://h.example.org:1?streamid=#!::r=x"), /fragment/);
  assert.throws(() => parseStreamUrl("rtmp://u:p@h.example.org/app/k"), /user info/);
  assert.throws(() => parseStreamUrl("srt://h.example.org:70000"), /out of range/);
  assert.throws(() => parseStreamUrl("not a url"), ParseError);
});

test("access control: key=value pairs, no repeats, no bare words", () => {
  assert.deepEqual(parseAccessControl("#!::u=a,r=b,s=c,t=stream,m=request"), { u: "a", r: "b", s: "c", t: "stream", m: "request" });
  assert.deepEqual(parseAccessControl("#!::"), {});
  assert.deepEqual(parseAccessControl("#!::r=a=b"), { r: "a=b" }, "split on the first '='");
  assert.throws(() => parseAccessControl("#!::r=a,r=b"), /repeats/);
  assert.throws(() => parseAccessControl("#!::r"), /no key=value/);
  assert.throws(() => parseAccessControl("live_x"), /no #!:: prefix/);
});

test("Moblin: the checks Moblin itself makes", () => {
  assert.throws(() => parseMoblinLink('moblin://x?{"streams":[]}'), /path is not empty/);
  assert.throws(() => parseMoblinLink('moblin:///p?{"streams":[]}'), /path is not empty/);
  assert.throws(() => parseMoblinLink("moblin://"), /with a query/);
  assert.throws(() => parseMoblinLink('moblin://?{"streams":[{"name":"a"}]}'), /name and url/);
  assert.throws(() => parseMoblinLink('moblin://?{"streams":[{"name":"a","url":"srt://h.example.org:1?streamid=#x"}]}'), /fragment/);
  assert.throws(() => parseMoblinLink('moblin://?{"streams":[{"name":"a","url":"srt://h.example.org:1","srt":{"latency":-1}}]}'), /Int32/);
  assert.throws(() => parseMoblinLink('moblin://?{"streams":[{"name":"a","url":"srt://h.example.org:1","video":{"codec":"VP9"}}]}'), /not a Moblin codec/);
  assert.throws(() => parseMoblinLink('moblin://?{"streams":[{"name":"a","url":"srt://h.example.org:1","srt":{"dnsLookupStrategy":"ipv4"}}]}'), /not a Moblin value/);
  const p = parseMoblinLink('moblin://?{"streams":[{"name":"a","url":" srt://h.example.org:1 ","extra":1}],"other":2}');
  assert.deepEqual(p.ignored, ["other", "streams[0].extra"]);
  assert.equal(p.streams[0].url, "srt://h.example.org:1", "url is trimmed, as Moblin does");
  assert.equal(p.streams[0].selected, false);
});

test("Moblin: reads the creator's own output style", () => {
  // As Moblin's deep link creator writes it: braces, brackets and quotes literal, the rest percent-encoded.
  const link = 'moblin://?{"streams":[{"name":"My%20stream","url":"srtla://h.example.org:5000?streamid=live_abc","video":{"codec":"H.265/HEVC"},"srt":{"latency":3000,"adaptiveBitrateEnabled":true,"dnsLookupStrategy":"System"}}]}';
  const p = parseMoblinLink(link);
  assert.equal(p.streams[0].name, "My stream");
  assert.equal(p.streams[0].endpoint.streamid, "live_abc");
  assert.equal(p.streams[0].codec, "H.265/HEVC");
  assert.equal(p.streams[0].srt?.latency, 3000);
});

test("Larix: repeated fields start a new connection", () => {
  const p = parseLarixLink("larix://set/v1?conn[][url]=srt%3A%2F%2Fa.example.org%3A1&conn[][name]=A&conn[][url]=rtmp%3A%2F%2Fb.example.org%2Fapp%2Fk&conn[][name]=B&enc[vid][res]=1920x1080");
  assert.equal(p.connections.length, 2);
  assert.deepEqual(p.connections.map((c) => c.name), ["A", "B"]);
  assert.deepEqual(p.other, [["enc[vid][res]", "1920x1080"]]);
  assert.throws(() => parseLarixLink("larix://set/v2?x=1"), ParseError);
  assert.throws(() => parseLarixLink("larix://set/v1?conn[][name]=A"), /no url/);
});

test("NOALBS: whole config, array or single entry", () => {
  const entry = { streamServer: { type: "Belabox", statsUrl: "http://192.0.2.10:8181/stats", publisher: "publish/live/feed1" }, name: "x", priority: 0, enabled: true };
  for (const text of [JSON.stringify({ switcher: { streamServers: [entry] } }), JSON.stringify([entry]), JSON.stringify(entry)]) {
    const [s] = parseNoalbsStanza(text);
    assert.deepEqual([s.type, s.shape, s.publisher, s.stats.port], ["Belabox", "belabox", "publish/live/feed1", 8181]);
  }
  assert.equal(parseNoalbsStanza(JSON.stringify([{ streamServer: { type: "Future", statsUrl: "https://h.example.org/s" } }]))[0].shape, undefined);
  assert.throws(() => parseNoalbsStanza("{}"), ParseError);
  assert.throws(() => parseNoalbsStanza(JSON.stringify([{ streamServer: { type: "Nginx" } }])), /statsUrl/);
});

test("IRLwhatever and generic payloads", () => {
  const p = parseIrlwhateverLink("irlwhatever://import/?name=A%20B&url=srtla%3A%2F%2Fh.example.org%3A5000%3Fstreamid%3Dlive_k&latency=2000");
  assert.deepEqual([p.name, p.endpoint.streamid, p.latency], ["A B", "live_k", 2000]);
  assert.throws(() => parseIrlwhateverLink("irlwhatever://import/?name=A"), /no url/);
  assert.throws(() => parseIrlwhateverLink("irlwhatever://import/?url=srt%3A%2F%2Fh.example.org%3A1&latency=2s"), /whole number/);
  const g = parseGenericPayload(JSON.stringify({ format: "stream-service-forged", v: 0, service: "s", host: "h.example.org", protocol: "srt", url: "srt://h.example.org:1" }));
  assert.equal(g.endpoint.port, 1);
  assert.throws(() => parseGenericPayload("{}"), ParseError);
});

test("parseAny detects each format", () => {
  assert.equal(parseAny('moblin://?{"streams":[]}').format, "moblin");
  assert.equal(parseAny("larix://set/v1?conn[][url]=rtmp%3A%2F%2Fh.example.org%2Fa%2Fb").format, "larix");
  assert.equal(parseAny("srtla://h.example.org:5000?streamid=x").format, "srt");
  assert.equal(parseAny("srt://h.example.org:4001?streamid=live_x").format, "srt");
  assert.equal(parseAny("SRT://h.example.org:4001").format, "srt");
  assert.equal(parseAny("irlwhatever://import/?url=srt%3A%2F%2Fh.example.org%3A1").format, "irlwhatever");
  assert.equal(parseAny('[{"streamServer":{"type":"Mediamtx","statsUrl":"http://h.example.org:9997/v3/paths/get/x"}}]').format, "noalbs");
  assert.equal(parseAny('{"format":"stream-service-forged","v":0,"service":"s","host":"h","protocol":"srt","url":"srt://h:1"}').format, "generic");
  assert.throws(() => parseAny("ftp://x"), ParseError);
});

test("parseAny recognises every output the forge produces for the catalog", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const { forgeLinks, FORMATS } = await import("../src/forge.ts");
  const dir = new URL("../catalog/", import.meta.url);
  let n = 0;
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "index.json")) {
    const doc = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
    for (const ing of doc.ingest) {
      const r = forgeLinks(doc, {
        key: "Pa7Rs2Tu9Vw4Xy6Za1Bc",
        passphrase: "parser passphrase 7",
        ingest: ing.id ?? ing.protocol,
        host: doc.deployment === "self-hosted" ? "relay.example.org" : undefined,
        name: "main",
      });
      for (const f of FORMATS) {
        const o = r.links[f];
        if (!o.ok) continue;
        assert.equal(parseAny(o.value).format, f, `${doc.id}/${ing.id ?? ing.protocol}/${f}: ${o.value.slice(0, 40)}`);
        n += 1;
      }
    }
  }
  assert.ok(n > 40, `${n} outputs`);
});

test("access control and Larix: prototype property names do not collide or pollute", () => {
  assert.deepEqual(parseAccessControl("#!::toString=1,constructor=2"), { toString: "1", constructor: "2" });
  const acProto = parseAccessControl("#!::__proto__=safe,r=live");
  assert.equal(Object.getPrototypeOf(acProto), Object.prototype);
  assert.equal(acProto["__proto__"], "safe");

  const p = parseLarixLink("larix://set/v1?conn[][url]=srt%3A%2F%2Fh.example.org%3A4000&conn[][toString]=ok&conn[][__proto__]=safe");
  assert.equal(p.connections.length, 1);
  assert.equal(p.connections[0].toString, "ok");
  assert.equal(Object.getPrototypeOf(p.connections[0]), Object.prototype);
});
