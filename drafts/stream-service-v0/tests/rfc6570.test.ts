import { test } from "node:test";
import assert from "node:assert/strict";
import { expand, matchTemplate, parseTemplate, templateVariables, TemplateError } from "../src/rfc6570.ts";

// Variables from RFC 6570 section 3.2 (and section 1.2 for the level examples).
const VARS = {
  count: ["one", "two", "three"],
  dom: ["example", "com"],
  dub: "me/too",
  hello: "Hello World!",
  half: "50%",
  var: "value",
  who: "fred",
  base: "http://example.com/" + "ho" + "me/",
  path: "/foo/bar",
  list: ["red", "green", "blue"],
  keys: { semi: ";", dot: ".", comma: "," },
  v: "6",
  x: "1024",
  y: "768",
  empty: "",
  empty_keys: {},
  undef: null,
} as const;

// [template, expected]: RFC 6570 section 1.2 (levels 1-4) and section 3.2.1-3.2.9.
const VECTORS: Record<string, [string, string][]> = {
  "1.2 level 1": [
    ["{var}", "value"],
    ["{hello}", "Hello%20World%21"],
  ],
  "1.2 level 2": [
    ["{+var}", "value"],
    ["{+hello}", "Hello%20World!"],
    ["{+path}/here", "/foo/bar/here"],
    ["here?ref={+path}", "here?ref=/foo/bar"],
    ["X{#var}", "X#value"],
    ["X{#hello}", "X#Hello%20World!"],
  ],
  "1.2 level 3": [
    ["map?{x,y}", "map?1024,768"],
    ["{x,hello,y}", "1024,Hello%20World%21,768"],
    ["{+x,hello,y}", "1024,Hello%20World!,768"],
    ["{+path,x}/here", "/foo/bar,1024/here"],
    ["{#x,hello,y}", "#1024,Hello%20World!,768"],
    ["{#path,x}/here", "#/foo/bar,1024/here"],
    ["X{.var}", "X.value"],
    ["X{.x,y}", "X.1024.768"],
    ["{/var}", "/value"],
    ["{/var,x}/here", "/value/1024/here"],
    ["{;x,y}", ";x=1024;y=768"],
    ["{;x,y,empty}", ";x=1024;y=768;empty"],
    ["{?x,y}", "?x=1024&y=768"],
    ["{?x,y,empty}", "?x=1024&y=768&empty="],
    ["?fixed=yes{&x}", "?fixed=yes&x=1024"],
    ["{&x,y,empty}", "&x=1024&y=768&empty="],
  ],
  "1.2 level 4": [
    ["{var:3}", "val"],
    ["{var:30}", "value"],
    ["{list}", "red,green,blue"],
    ["{list*}", "red,green,blue"],
    ["{keys}", "semi,%3B,dot,.,comma,%2C"],
    ["{keys*}", "semi=%3B,dot=.,comma=%2C"],
    ["{+path:6}/here", "/foo/b/here"],
    ["{+list}", "red,green,blue"],
    ["{+list*}", "red,green,blue"],
    ["{+keys}", "semi,;,dot,.,comma,,"],
    ["{+keys*}", "semi=;,dot=.,comma=,"],
    ["{#path:6}/here", "#/foo/b/here"],
    ["{#list}", "#red,green,blue"],
    ["{#list*}", "#red,green,blue"],
    ["{#keys}", "#semi,;,dot,.,comma,,"],
    ["{#keys*}", "#semi=;,dot=.,comma=,"],
    ["X{.var:3}", "X.val"],
    ["X{.list}", "X.red,green,blue"],
    ["X{.list*}", "X.red.green.blue"],
    ["X{.keys}", "X.semi,%3B,dot,.,comma,%2C"],
    ["X{.keys*}", "X.semi=%3B.dot=..comma=%2C"],
    ["{/var:1,var}", "/v/value"],
    ["{/list}", "/red,green,blue"],
    ["{/list*}", "/red/green/blue"],
    ["{/list*,path:4}", "/red/green/blue/%2Ffoo"],
    ["{/keys}", "/semi,%3B,dot,.,comma,%2C"],
    ["{/keys*}", "/semi=%3B/dot=./comma=%2C"],
    ["{;hello:5}", ";hello=Hello"],
    ["{;list}", ";list=red,green,blue"],
    ["{;list*}", ";list=red;list=green;list=blue"],
    ["{;keys}", ";keys=semi,%3B,dot,.,comma,%2C"],
    ["{;keys*}", ";semi=%3B;dot=.;comma=%2C"],
    ["{?var:3}", "?var=val"],
    ["{?list}", "?list=red,green,blue"],
    ["{?list*}", "?list=red&list=green&list=blue"],
    ["{?keys}", "?keys=semi,%3B,dot,.,comma,%2C"],
    ["{?keys*}", "?semi=%3B&dot=.&comma=%2C"],
    ["{&var:3}", "&var=val"],
    ["{&list}", "&list=red,green,blue"],
    ["{&list*}", "&list=red&list=green&list=blue"],
    ["{&keys}", "&keys=semi,%3B,dot,.,comma,%2C"],
    ["{&keys*}", "&semi=%3B&dot=.&comma=%2C"],
  ],
  "3.2.1 variable expansion": [
    ["{count}", "one,two,three"],
    ["{count*}", "one,two,three"],
    ["{/count}", "/one,two,three"],
    ["{/count*}", "/one/two/three"],
    ["{;count}", ";count=one,two,three"],
    ["{;count*}", ";count=one;count=two;count=three"],
    ["{?count}", "?count=one,two,three"],
    ["{?count*}", "?count=one&count=two&count=three"],
    ["{&count*}", "&count=one&count=two&count=three"],
  ],
  "3.2.2 simple string expansion": [
    ["{var}", "value"],
    ["{hello}", "Hello%20World%21"],
    ["{half}", "50%25"],
    ["O{empty}X", "OX"],
    ["O{undef}X", "OX"],
    ["{x,y}", "1024,768"],
    ["{x,hello,y}", "1024,Hello%20World%21,768"],
    ["?{x,empty}", "?1024,"],
    ["?{x,undef}", "?1024"],
    ["?{undef,y}", "?768"],
    ["{var:3}", "val"],
    ["{var:30}", "value"],
    ["{list}", "red,green,blue"],
    ["{list*}", "red,green,blue"],
    ["{keys}", "semi,%3B,dot,.,comma,%2C"],
    ["{keys*}", "semi=%3B,dot=.,comma=%2C"],
  ],
  "3.2.3 reserved expansion": [
    ["{+var}", "value"],
    ["{+hello}", "Hello%20World!"],
    ["{+half}", "50%25"],
    ["{base}index", "http%3A%2F%2Fexample.com%2Fhome%2Findex"],
    ["{+base}index", "http://example.com/" + "ho" + "me/index"],
    ["O{+empty}X", "OX"],
    ["O{+undef}X", "OX"],
    ["{+path}/here", "/foo/bar/here"],
    ["here?ref={+path}", "here?ref=/foo/bar"],
    ["up{+path}{var}/here", "up/foo/barvalue/here"],
    ["{+x,hello,y}", "1024,Hello%20World!,768"],
    ["{+path,x}/here", "/foo/bar,1024/here"],
    ["{+path:6}/here", "/foo/b/here"],
    ["{+list}", "red,green,blue"],
    ["{+list*}", "red,green,blue"],
    ["{+keys}", "semi,;,dot,.,comma,,"],
    ["{+keys*}", "semi=;,dot=.,comma=,"],
  ],
  "3.2.4 fragment expansion": [
    ["{#var}", "#value"],
    ["{#hello}", "#Hello%20World!"],
    ["{#half}", "#50%25"],
    ["foo{#empty}", "foo#"],
    ["foo{#undef}", "foo"],
    ["{#x,hello,y}", "#1024,Hello%20World!,768"],
    ["{#path,x}/here", "#/foo/bar,1024/here"],
    ["{#path:6}/here", "#/foo/b/here"],
    ["{#list}", "#red,green,blue"],
    ["{#list*}", "#red,green,blue"],
    ["{#keys}", "#semi,;,dot,.,comma,,"],
    ["{#keys*}", "#semi=;,dot=.,comma=,"],
  ],
  "3.2.5 label expansion": [
    ["{.who}", ".fred"],
    ["{.who,who}", ".fred.fred"],
    ["{.half,who}", ".50%25.fred"],
    ["www{.dom*}", "www.example.com"],
    ["X{.var}", "X.value"],
    ["X{.empty}", "X."],
    ["X{.undef}", "X"],
    ["X{.var:3}", "X.val"],
    ["X{.list}", "X.red,green,blue"],
    ["X{.list*}", "X.red.green.blue"],
    ["X{.keys}", "X.semi,%3B,dot,.,comma,%2C"],
    ["X{.keys*}", "X.semi=%3B.dot=..comma=%2C"],
    ["X{.empty_keys}", "X"],
    ["X{.empty_keys*}", "X"],
  ],
  "3.2.6 path segment expansion": [
    ["{/who}", "/fred"],
    ["{/who,who}", "/fred/fred"],
    ["{/half,who}", "/50%25/fred"],
    ["{/who,dub}", "/fred/me%2Ftoo"],
    ["{/var}", "/value"],
    ["{/var,empty}", "/value/"],
    ["{/var,undef}", "/value"],
    ["{/var,x}/here", "/value/1024/here"],
    ["{/var:1,var}", "/v/value"],
    ["{/list}", "/red,green,blue"],
    ["{/list*}", "/red/green/blue"],
    ["{/list*,path:4}", "/red/green/blue/%2Ffoo"],
    ["{/keys}", "/semi,%3B,dot,.,comma,%2C"],
    ["{/keys*}", "/semi=%3B/dot=./comma=%2C"],
  ],
  "3.2.7 path-style parameter expansion": [
    ["{;who}", ";who=fred"],
    ["{;half}", ";half=50%25"],
    ["{;empty}", ";empty"],
    ["{;v,empty,who}", ";v=6;empty;who=fred"],
    ["{;v,bar,who}", ";v=6;who=fred"],
    ["{;x,y}", ";x=1024;y=768"],
    ["{;x,y,empty}", ";x=1024;y=768;empty"],
    ["{;x,y,undef}", ";x=1024;y=768"],
    ["{;hello:5}", ";hello=Hello"],
    ["{;list}", ";list=red,green,blue"],
    ["{;list*}", ";list=red;list=green;list=blue"],
    ["{;keys}", ";keys=semi,%3B,dot,.,comma,%2C"],
    ["{;keys*}", ";semi=%3B;dot=.;comma=%2C"],
  ],
  "3.2.8 form-style query expansion": [
    ["{?who}", "?who=fred"],
    ["{?half}", "?half=50%25"],
    ["{?x,y}", "?x=1024&y=768"],
    ["{?x,y,empty}", "?x=1024&y=768&empty="],
    ["{?x,y,undef}", "?x=1024&y=768"],
    ["{?var:3}", "?var=val"],
    ["{?list}", "?list=red,green,blue"],
    ["{?list*}", "?list=red&list=green&list=blue"],
    ["{?keys}", "?keys=semi,%3B,dot,.,comma,%2C"],
    ["{?keys*}", "?semi=%3B&dot=.&comma=%2C"],
  ],
  "3.2.9 form-style query continuation": [
    ["{&who}", "&who=fred"],
    ["{&half}", "&half=50%25"],
    ["?fixed=yes{&x}", "?fixed=yes&x=1024"],
    ["{&x,y,empty}", "&x=1024&y=768&empty="],
    ["{&var:3}", "&var=val"],
    ["{&list}", "&list=red,green,blue"],
    ["{&list*}", "&list=red&list=green&list=blue"],
    ["{&keys}", "&keys=semi,%3B,dot,.,comma,%2C"],
    ["{&keys*}", "&semi=%3B&dot=.&comma=%2C"],
  ],
};

for (const [section, cases] of Object.entries(VECTORS)) {
  test(`RFC 6570 ${section}`, () => {
    for (const [template, expected] of cases) {
      assert.equal(expand(template, VARS), expected, template);
    }
  });
}

test("RFC 6570 vector count", () => {
  const n = Object.values(VECTORS).reduce((a, c) => a + c.length, 0);
  assert.ok(n >= 150, `expected at least 150 vectors, got ${n}`);
});

test("prefix counts characters, not bytes, and UTF-8 is percent-encoded", () => {
  assert.equal(expand("{v:2}", { v: "äöü" }), "%C3%A4%C3%B6");
  assert.equal(expand("{+v}", { v: "a b€" }), "a%20b%E2%82%AC");
  assert.equal(expand("{+v}", { v: "a%20b" }), "a%20b", "valid triplets pass through reserved expansion");
  assert.equal(expand("{v}", { v: "a%20b" }), "a%2520b", "simple expansion re-encodes '%'");
});

test("literals outside expressions keep reserved characters and encode the rest", () => {
  assert.equal(expand("srt://{host}:4000", { host: "fra.relay.example.org" }), "srt://fra.relay.example.org:4000");
  assert.equal(expand("a€{x}", { x: "1" }), "a%E2%82%AC1");
});

test("stream-service templates", () => {
  const vars = { host: "ams.relay.example.org", key: "Ab3_x-9~Q" };
  assert.equal(expand("srtla://{host}:5000", vars), "srtla://ams.relay.example.org:5000");
  assert.equal(expand("live_{key}", vars), "live_Ab3_x-9~Q");
  assert.equal(expand("rtmp://{host}/live/{key}", { ...vars, key: "a/b c" }), "rtmp://ams.relay.example.org/live/a%2Fb%20c");
  assert.equal(expand("#!::r=live/{key},m=publish", vars), "#!::r=live/Ab3_x-9~Q,m=publish");
});

test("numbers and booleans expand as strings", () => {
  assert.equal(expand("{?port,on}", { port: 5000, on: true }), "?port=5000&on=true");
});

test("malformed templates throw TemplateError", () => {
  for (const bad of ["{", "{var", "var}", "{}", "{=var}", "{!var}", "{var:0}", "{var:10000}", "{va r}", "{var:3*}", "a b{x}", "50%{x}", "{{x}}", "a\x7fb", "a\u0085b", "a\uD800b"]) {
    assert.throws(() => parseTemplate(bad), TemplateError, bad);
  }
  assert.throws(() => expand("{list:3}", { list: ["a"] }), TemplateError, "prefix on composite");
  assert.throws(() => expand("{v}", { v: "bad\uD800surrogate" }), TemplateError, "lone surrogate in value");
});

test("matchTemplate handles prototype property names and avoids ReDoS", () => {
  assert.deepEqual(matchTemplate("x/{toString}/{constructor}", "x/hello/world"), { toString: "hello", constructor: "world" });
  const protoMatch = matchTemplate("x/{__proto__}", "x/val");
  assert.ok(protoMatch && Object.prototype.hasOwnProperty.call(protoMatch, "__proto__"));
  assert.equal(protoMatch!["__proto__"], "val");
  assert.equal(Object.getPrototypeOf(protoMatch), Object.prototype);
  const started = performance.now();
  assert.equal(matchTemplate("{+a}{+b}{+c}{+d}{+e}{+f}!", "a".repeat(80)), null);
  assert.equal(matchTemplate("{a}{b}{c}{d}{e}{f}!", "a".repeat(80)), null);
  assert.ok(performance.now() - started < 500, "memoized matchTemplate stays bounded without ReDoS");
});

test("templateVariables lists names in order", () => {
  assert.deepEqual(templateVariables("srt://{host}:4000/{key}{?host,region}"), ["host", "key", "region"]);
});

test("matchTemplate reverses simple templates", () => {
  assert.deepEqual(matchTemplate("rtmp://{host}/live/{key}", "rtmp://fra.example.org/live/a%2Fb%20c"), {
    host: "fra.example.org",
    key: "a/b c",
  });
  assert.deepEqual(matchTemplate("live_{key}", "live_abc"), { key: "abc" });
  assert.equal(matchTemplate("live_{key}", "play_abc"), null);
  assert.equal(matchTemplate("{key}/{key}", "a/b"), null, "repeated variable must agree");
  assert.deepEqual(matchTemplate("{key}/{key}", "a/a"), { key: "a" });
  assert.deepEqual(matchTemplate("x{+rest}", "x/a/b?c"), { rest: "/a/b?c" });
  assert.throws(() => matchTemplate("{?key}", "?key=a"), TemplateError);
});

test("expand then match round-trips arbitrary keys", () => {
  const alphabet = "abcXYZ019-._~!$&'()*+,;=:@/?#[]% äé€😀";
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 300; i += 1) {
    const chars = Array.from(alphabet);
    const len = 1 + Math.floor(rnd() * 24);
    let key = "";
    for (let j = 0; j < len; j += 1) key += chars[Math.floor(rnd() * chars.length)];
    const uri = expand("srt://{host}:4000/live_{key}", { host: "h.example.org", key });
    assert.deepEqual(matchTemplate("srt://{host}:4000/live_{key}", uri), { host: "h.example.org", key });
  }
});
