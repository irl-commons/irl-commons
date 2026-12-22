import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const KEY = "Zq7Wm2Xk9Rt4Lp8Vn3Bc";
const PASS = "local only passphrase";

function run(args: string[], opts: { env?: Record<string, string>; input?: string } = {}) {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", NODE_OPTIONS: process.env.NODE_OPTIONS ?? "", ...opts.env };
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, env, input: opts.input ?? "", encoding: "utf8", timeout: 30_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("a key on the command line is refused, in every spelling", () => {
  for (const flag of [`--key=${KEY}`, "--key", "--passphrase=x", "--stream-key=x"]) {
    const r = run(["forge", "catalog/example-srt-cloud.json", flag, ...(flag === "--key" ? [KEY] : [])]);
    assert.equal(r.code, 2, flag);
    assert.match(r.err, /refused/);
    assert.ok(!r.out.includes(KEY) && !r.err.includes(KEY));
  }
});

test("forge takes the key from the environment and round-trips every format", () => {
  const r = run(["forge", "catalog/example-srt-cloud.json", "--region", "eu-west", "--roundtrip"], {
    env: { STREAM_SERVICE_KEY: KEY, STREAM_SERVICE_PASSPHRASE: PASS },
  });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^## moblin \(source-checked\)$/m);
  assert.ok(r.out.includes(`r%3Dingest%2F${KEY}`));
  assert.ok(!r.err.includes(KEY), "round-trip report masks secrets");
  assert.ok(!/^FAIL/m.test(r.err));
});

test("forge reads the key from stdin and a custom env var", () => {
  const a = run(["forge", "catalog/community-test-relay.json", "--key-stdin", "--format", "srt", "--ingest", "srt"], { input: `${KEY}\nignored\n` });
  assert.equal(a.code, 0, a.err);
  assert.equal(a.out.trim(), `srt://eu.test-relay.example.invalid:4001?streamid=live_${KEY}`);
  const b = run(["forge", "catalog/community-test-relay.json", "--key-env", "MY_KEY", "--format", "srt", "--ingest", "srt"], { env: { MY_KEY: KEY } });
  assert.equal(b.out, a.out);
});

test("parse recovers what forge wrote", () => {
  const f = run(["forge", "catalog/selfhost-mediamtx.json", "--host", "192.0.2.10", "--format", "larix"], { env: { STREAM_SERVICE_KEY: KEY } });
  assert.equal(f.code, 0, f.err);
  const p = run(["parse", f.out.trim()]);
  const parsed = JSON.parse(p.out);
  assert.equal(parsed.format, "larix");
  assert.equal(parsed.parsed.connections[0].srtstreamid, `#!::r=live/${KEY},m=publish`);
});

test("diag never contains the key or passphrase", () => {
  const r = run(["diag", "catalog/example-srt-cloud.json", "--region", "eu-west"], { env: { STREAM_SERVICE_KEY: KEY, STREAM_SERVICE_PASSPHRASE: PASS } });
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).format, "stream-service-diagnostics");
  for (const s of [KEY, PASS, encodeURIComponent(PASS)]) assert.ok(!r.out.includes(s));
});

test("catalog, fixtures and validate report success, and validate fails a bad fixture", () => {
  assert.equal(run(["catalog"]).code, 0);
  const fx = run(["fixtures", "test"]);
  assert.equal(fx.code, 0, fx.out);
  assert.match(fx.out, /(\d+)\/\1 fixtures pass/);
  assert.equal(run(["validate", "catalog/selfhost-mediamtx.json", "fixtures/valid/01-minimal-self-hosted.json"]).code, 0);
  const bad = run(["validate", "fixtures/invalid/01-missing-format.json"]);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /^FAIL/m);
});

test("forge errors are reported without a stack trace", () => {
  const r = run(["forge", "catalog/example-srt-cloud.json", "--region", "mars"], { env: { STREAM_SERVICE_KEY: KEY } });
  assert.equal(r.code, 1);
  assert.match(r.err, /^error: /);
  assert.ok(!r.err.includes("    at "));
});
