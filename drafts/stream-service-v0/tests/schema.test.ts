import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { renderSchema, SCHEMA_PATH } from "../scripts/gen-schema.ts";
import { Validator, SchemaCompileError } from "../src/jsonschema.ts";
import { runFixtures } from "../src/fixtures.ts";
import { validateService, STREAM_SERVICE_SCHEMA } from "../src/validate.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("committed schema matches scripts/gen-schema.ts", () => {
  assert.equal(readFileSync(SCHEMA_PATH, "utf8"), renderSchema());
});

test("schema is draft 2020-12 with the irl-commons conventions", () => {
  const s = STREAM_SERVICE_SCHEMA as Record<string, any>;
  assert.equal(s.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(s.properties.format.const, "stream-service");
  assert.equal(s.properties.v.const, 0);
  assert.equal(s.additionalProperties, false);
  assert.ok("^x_[a-z0-9]+_[a-z0-9_]+$" in s.patternProperties, "x_<owner>_ extensions, as in stream-status");
  assert.match(s.description, /Never a stream key/);
});

test("every fixture passes for its stated reason", () => {
  const results = runFixtures(`${ROOT}/fixtures`);
  const failed = results.filter((r) => !r.ok);
  assert.deepEqual(failed, [], failed.map((f) => `${f.file}: ${f.detail}`).join("\n"));
  assert.ok(results.length >= 50, `expected 50+ fixtures, ran ${results.length}`);
  const secrets = results.filter((r) => r.file.includes("secret-"));
  assert.ok(secrets.length >= 14, "secret-injection fixtures");
});

test("every catalog entry and the .well-known fixture validate", () => {
  const files = readdirSync(`${ROOT}/catalog`).filter((f) => f.endsWith(".json") && f !== "index.json");
  assert.equal(files.length, 6);
  for (const f of [...files.map((f) => `catalog/${f}`), "well-known/.well-known/stream-service.json"]) {
    const r = validateService(JSON.parse(readFileSync(`${ROOT}/${f}`, "utf8")));
    assert.ok(r.ok, `${f}: ${r.errors.map((e) => e.message).join("; ")}`);
  }
});

test("catalog index lists every catalog file with matching ids", () => {
  const index = JSON.parse(readFileSync(`${ROOT}/catalog/index.json`, "utf8"));
  assert.equal(index.format, "stream-service-catalog");
  const files = readdirSync(`${ROOT}/catalog`).filter((f) => f.endsWith(".json") && f !== "index.json").sort();
  assert.deepEqual(index.entries.map((e: any) => e.file).sort(), files);
  for (const e of index.entries) {
    const doc = JSON.parse(readFileSync(`${ROOT}/catalog/${e.file}`, "utf8"));
    assert.equal(doc.id, e.id);
    assert.equal(doc.published_by, e.published_by);
    assert.equal(doc.deployment, e.deployment);
  }
});

test("catalog uses reserved example domains only", () => {
  for (const f of readdirSync(`${ROOT}/catalog`)) {
    const text = readFileSync(`${ROOT}/catalog/${f}`, "utf8");
    for (const m of text.matchAll(/(?:https?|srtla?|rtmps?|rist):\/\/([a-z0-9.-]+)/g)) {
      assert.match(m[1], /(?:^|\.)example\.(?:org|invalid)$/, `${f}: ${m[1]}`);
    }
    for (const m of text.matchAll(/"host":\s*"([^"]+)"/g)) assert.match(m[1], /\.example\.(?:org|invalid)$/, `${f}: ${m[1]}`);
  }
});

test("reader mode turns unknown fields into warnings but keeps secret rules", () => {
  const doc = JSON.parse(readFileSync(`${ROOT}/fixtures/valid/02-concept-example.json`, "utf8")).service;
  const withUnknown = { ...doc, notes: "added by a newer producer" };
  assert.equal(validateService(withUnknown).ok, false);
  const reader = validateService(withUnknown, { mode: "reader" });
  assert.equal(reader.ok, true);
  assert.match(reader.warnings[0].message, /ignored unknown field/);
  assert.equal(validateService({ ...doc, streamKey: "x" }, { mode: "reader" }).ok, false);
});

test("validator messages never echo the secret they caught", () => {
  const doc = JSON.parse(readFileSync(`${ROOT}/fixtures/valid/02-concept-example.json`, "utf8")).service;
  const key = "Qz7Lp2Xc9Vb4Nm6Ks1Ty";
  const bad = structuredClone(doc);
  bad.ingest[0].srt.streamid = `live_${key}`;
  bad.ingest[1].url = `rtmp://{host}/live/{key}?token=${key}`;
  bad.regions[0].label = `Frankfurt ${key}`;
  const r = validateService(bad);
  assert.equal(r.ok, false);
  for (const e of r.errors) assert.ok(!e.message.includes(key) && !e.message.includes(key.slice(0, 12)), e.message);
});

test("jsonschema: unknown keywords, formats and remote refs are compile errors", () => {
  assert.throws(() => new Validator({ type: "string", unevaluatedProperties: false }), SchemaCompileError);
  assert.throws(() => new Validator({ type: "string", format: "email" }), SchemaCompileError);
  assert.throws(() => new Validator({ $ref: "https://example.org/remote.json" }), SchemaCompileError);
  assert.throws(() => new Validator({ $ref: "#/$defs/missing" }), SchemaCompileError);
});

test("jsonschema: core keywords", () => {
  const v = new Validator({
    type: "object",
    required: ["a"],
    properties: {
      a: { type: "integer", minimum: 1, maximum: 3 },
      b: { type: "array", items: { enum: ["x", "y"] }, uniqueItems: true, maxItems: 2 },
      c: { oneOf: [{ type: "string" }, { type: "null" }] },
      d: { type: "string", format: "date" },
      e: { type: "string", pattern: "^é+$", minLength: 2 },
    },
    additionalProperties: false,
    dependentRequired: { b: ["c"] },
  });
  assert.deepEqual(v.validate({ a: 2, b: ["x"], c: null, d: "2024-02-29", e: "éé" }), []);
  const msgs = (x: unknown) => v.validate(x).map((e) => e.message);
  assert.deepEqual(msgs({}), ["'a' is a required property"]);
  assert.deepEqual(msgs({ a: 4 }), ["4 is greater than the maximum of 3"]);
  assert.deepEqual(msgs({ a: 1.5 }), ["1.5 is not of type 'integer'"]);
  assert.ok(msgs({ a: 1, b: ["x", "x"], c: 1 }).includes("['x', 'x'] has non-unique elements"));
  assert.deepEqual(msgs({ a: 1, d: "2023-02-29" }), ["'2023-02-29' is not a 'date'"]);
  assert.deepEqual(msgs({ a: 1, e: "é" }), ["'é' is too short"]);
  assert.deepEqual(msgs({ a: 1, z: 1 }), ["Additional properties are not allowed ('z' was unexpected)"]);
  assert.deepEqual(msgs({ a: 1, b: [] }), ["'c' is a dependency of 'b'"]);
});

test("python-jsonschema cross-check agrees (skipped when python3 or jsonschema is missing)", (t) => {
  const r = spawnSync("python3", ["-I", `${ROOT}/tools/crosscheck.py`], { encoding: "utf8" });
  if (r.error || /^skip:/.test(r.stdout)) {
    t.skip("python3 with jsonschema not available");
    return;
  }
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ok$/m);
});
