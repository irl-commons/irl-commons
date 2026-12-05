/**
 * The Moblin compatibility map, checked against Moblin's Swift sources when a
 * local checkout is available via MOBLIN_SWIFT_DIR (holding
 * ModelSettingsUrl.swift, DeepLinkCreatorSettingsView.swift,
 * DeepLinkCreatorStreamSettingsView.swift, SettingsDeepLinkCreator.swift and
 * Settings.swift). Without it the source checks are skipped, not faked.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MOBLIN_COMPAT, MOBLIN_DNS_STRATEGIES, MOBLIN_KNOWN_KEYS, MOBLIN_SOURCE_ANCHORS } from "../src/moblin.ts";

const SRC = process.env.MOBLIN_SWIFT_DIR;
const available = !!SRC && existsSync(join(SRC, "ModelSettingsUrl.swift"));

test("every cited Swift line says what the compatibility map claims", { skip: !available && "MOBLIN_SWIFT_DIR not set" }, () => {
  for (const a of MOBLIN_SOURCE_ANCHORS) {
    const lines = readFileSync(join(SRC!, a.file), "utf8").split("\n");
    assert.ok(lines[a.line - 1]?.includes(a.contains), `${a.file}:${a.line} should contain ${JSON.stringify(a.contains)}, has ${JSON.stringify(lines[a.line - 1]?.trim())}`);
  }
});

test("every key the import reads is in MOBLIN_KNOWN_KEYS, and nothing else", { skip: !available && "MOBLIN_SWIFT_DIR not set" }, () => {
  const src = readFileSync(join(SRC!, "ModelSettingsUrl.swift"), "utf8");
  const read = (obj: string) => [...src.matchAll(new RegExp(`\\b${obj}\\.([a-zA-Z]+)\\b`, "g"))].map((m) => m[1]);
  const uniq = (xs: string[]) => [...new Set(xs)].sort();
  // stream.<field> and the nested objects' fields, as handleSettingsUrlsDefaultStreams reads them.
  const streamFields = uniq(read("stream").filter((f) => f !== "id"));
  assert.deepEqual(streamFields, [...MOBLIN_KNOWN_KEYS.stream].sort());
  assert.deepEqual(uniq(read("video")), [...MOBLIN_KNOWN_KEYS.video].sort());
  assert.deepEqual(uniq(read("srt")), [...MOBLIN_KNOWN_KEYS.srt].sort());
  assert.deepEqual(uniq(read("audio")), [...MOBLIN_KNOWN_KEYS.audio].sort());
  assert.deepEqual(uniq(read("obs")), [...MOBLIN_KNOWN_KEYS.obs].sort());
  assert.deepEqual(uniq(read("twitch")), [...MOBLIN_KNOWN_KEYS.twitch].sort());
  assert.deepEqual(uniq(read("kick")), [...MOBLIN_KNOWN_KEYS.kick].sort());
  for (const top of MOBLIN_KNOWN_KEYS.settings) assert.ok(src.includes(`settings.${top}`), top);
  const settings = readFileSync(join(SRC!, "Settings.swift"), "utf8");
  const dns = /enum SettingsDnsLookupStrategy[^{]*\{([^}]*)\}/.exec(settings)![1];
  assert.deepEqual([...dns.matchAll(/= "([^"]+)"/g)].map((m) => m[1]), [...MOBLIN_DNS_STRATEGIES]);
});

test("the compatibility map covers every field the forge writes", () => {
  const fields = MOBLIN_COMPAT.map((c) => c.field);
  for (const f of ["streams[].name", "streams[].url", "streams[].selected", "streams[].video.codec", "streams[].srt.latency", "streams[].srt.adaptiveBitrateEnabled", "streams[].srt.dnsLookupStrategy"]) {
    assert.ok(fields.includes(f), f);
  }
  assert.deepEqual(MOBLIN_COMPAT.filter((c) => c.evidence === "upstream").map((c) => c.field), ["streams[].video.codec"]);
});
