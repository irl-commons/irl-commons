import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { forgeLinks, type UserConfig } from "../src/forge.ts";
import { roundTrip } from "../src/roundtrip.ts";
import type { ServiceDoc } from "../src/types.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const docs: ServiceDoc[] = readdirSync(`${ROOT}/catalog`)
  .filter((f) => f.endsWith(".json") && f !== "index.json")
  .map((f) => JSON.parse(readFileSync(`${ROOT}/catalog/${f}`, "utf8")));

// Keys that stress each format's encoding: plain, URL-reserved characters, non-ASCII.
const KEYS = ["Ab3dE5fG7hJ9kL1m", "k-1_2.3~4", "a/b?c#d&e=f,g;h", "ключ-🔑-key", "x"];

function* cases(): Generator<[ServiceDoc, UserConfig, string]> {
  for (const doc of docs) {
    const regions = doc.regions?.map((r) => r.id) ?? [undefined];
    for (const ing of doc.ingest) {
      for (const region of regions) {
        if (region && ing.regions && !ing.regions.includes(region)) continue;
        for (const key of KEYS) {
          const cfg: UserConfig = {
            key,
            region,
            host: doc.deployment === "self-hosted" ? "box.example.org" : undefined,
            ingest: ing.id,
            name: "cam-1",
            passphrase: "correct horse battery",
            latencyMs: 1700,
          };
          yield [doc, cfg, `${doc.id}/${ing.id}/${region ?? "self"}/${JSON.stringify(key)}`];
        }
      }
    }
  }
}

test("every catalog service × ingest × region × key round-trips through the independent parsers", () => {
  let checked = 0;
  let rows = 0;
  const formats = new Map<string, number>();
  for (const [doc, cfg, label] of cases()) {
    const forged = forgeLinks(doc, cfg);
    const report = roundTrip(doc, cfg, forged);
    const bad = report.rows.filter((r) => !r.ok);
    assert.deepEqual(bad, [], `${label}: ${bad.map((b) => `${b.format}.${b.field} expected ${b.expected} got ${b.actual}`).join("; ")}`);
    checked += 1;
    rows += report.rows.length;
    for (const r of report.rows) formats.set(r.format, (formats.get(r.format) ?? 0) + 1);
    // The key must come back exactly in every format that carries it.
    for (const f of ["moblin", "larix", "srt", "irlwhatever", "generic"] as const) {
      if (!forged.links[f].ok) continue;
      const keyRow = report.rows.find((r) => r.format === f && r.field === "key");
      if (doc.auth.key !== "none") assert.ok(keyRow, `${label}: ${f} has no key row`);
    }
  }
  assert.ok(checked >= 60, `cases: ${checked}`);
  assert.ok(rows >= 2000, `rows: ${rows}`);
  for (const f of ["moblin", "larix", "srt", "noalbs", "irlwhatever", "generic"]) assert.ok((formats.get(f) ?? 0) > 0, `${f} never checked`);
});

test("round trip catches a tampered link", () => {
  const doc = docs.find((d) => d.id === "community-test-relay")!;
  const cfg: UserConfig = { key: "Ab3dE5fG7hJ9kL1m", ingest: "srt" };
  const forged = forgeLinks(doc, cfg);
  const tampered = {
    ...forged,
    links: {
      ...forged.links,
      srt: { ...forged.links.srt, value: (forged.links.srt as { value: string }).value.replace("live_Ab3", "live_Zb3") },
      larix: { ...forged.links.larix, value: (forged.links.larix as { value: string }).value.replace("4001", "4002") },
    },
  } as typeof forged;
  const report = roundTrip(doc, cfg, tampered);
  const bad = report.rows.filter((r) => !r.ok).map((r) => `${r.format}.${r.field}`);
  assert.ok(bad.includes("srt.key"), bad.join(","));
  assert.ok(bad.includes("larix.port"), bad.join(","));
  assert.equal(report.ok, false);
});
