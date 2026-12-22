import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  CATALOG,
  FORMAT_INFO,
  checkServiceJson,
  choices,
  computeView,
  dummyKey,
  dummyPassphrase,
  inspect,
  maskSegments,
  maskText,
  qrFor,
  summarize,
} from "../src/web/model.ts";
import { FORMATS, type Forged, type UserConfig } from "../src/forge.ts";
import type { ServiceDoc } from "../src/types.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const KEY = "Kq4Zt8Wn2Vx6Rb1Mj9Lp";
const PASS = "workbench passphrase 42";

function cfgFor(doc: ServiceDoc, ingest?: string, region?: string): UserConfig {
  const c = choices(doc, ingest, region);
  return {
    key: c.needsKey ? KEY : undefined,
    passphrase: c.passphrase === "optional" || c.passphrase === "required" ? PASS : undefined,
    ingest: c.ingestValue,
    region: c.region,
    host: c.needsHost ? "relay.example.org" : undefined,
    name: c.usesName ? "main" : undefined,
  };
}

test("model: the catalog has six services and every ingest/region forges with a clean round trip and no leaks", () => {
  assert.equal(CATALOG.length, 6);
  let combos = 0;
  for (const entry of CATALOG) {
    for (const ing of entry.doc.ingest) {
      const ingestId = ing.id ?? ing.protocol;
      const regions = choices(entry.doc, ingestId).regions.map((r) => r.value);
      for (const region of regions.length ? regions : [undefined]) {
        const view = computeView(entry.doc, cfgFor(entry.doc, ingestId, region));
        assert.ok(view.ok, `${entry.id}/${ingestId}/${region}: ${!view.ok && view.error}`);
        assert.ok(view.report.ok, `${entry.id}/${ingestId}: ${JSON.stringify(view.report.rows.filter((r) => !r.ok))}`);
        for (const l of view.leaks) assert.equal(l.state, "clean", `${entry.id}/${ingestId}: ${l.target} ${l.detail}`);
        assert.ok(!view.serviceJson.includes(KEY));
        if (view.diagnostics.ok) assert.ok(!view.diagnostics.text.includes(KEY) && !view.diagnostics.text.includes(PASS));
        combos += 1;
      }
    }
  }
  assert.ok(combos >= 15, `${combos} combinations`);
});

test("model: choices follow the ingest's regions and the document's needs", () => {
  const cloud = CATALOG.find((c) => c.id === "example-srt-cloud")!.doc;
  const srtla = cloud.ingest.find((i) => i.protocol === "srtla")!;
  const c = choices(cloud, srtla.id ?? "srtla", "us-east");
  assert.deepEqual(c.regions.map((r) => r.value), ["eu-west"], "srtla2 is offered in eu-west only");
  assert.equal(c.region, "eu-west", "a stale region falls back to one that offers the ingest");
  assert.equal(c.passphrase, "required");
  const rist = CATALOG.find((x) => x.id === "example-rist-fallback")!.doc;
  assert.equal(choices(rist).passphrase, "key");
  const whip = CATALOG.find((x) => x.id === "example-whip-edge")!.doc;
  assert.equal(choices(whip).usesName, true);
  const sls = CATALOG.find((x) => x.id === "selfhost-sls-srtla")!.doc;
  assert.equal(choices(sls).needsHost, true);
  assert.deepEqual(choices(sls).regions, []);
});

test("model: forge problems become a message, not an exception", () => {
  const sls = CATALOG.find((x) => x.id === "selfhost-sls-srtla")!.doc;
  const v = computeView(sls, { key: KEY });
  assert.equal(v.ok, false);
  assert.match(!v.ok ? v.error : "", /self-hosted/);
});

test("model: pasted JSON syntax errors give a position and never quote the input", () => {
  const text = `{\n  "format": "stream-service",\n  "id": "x" "${KEY}"\n}`;
  const r = checkServiceJson(text);
  assert.equal(r.ok, false);
  assert.ok(r.syntax);
  assert.equal(r.syntax.line, 3);
  assert.ok(!r.syntax.message.includes(KEY), r.syntax.message);
  assert.ok(!r.syntax.message.includes("Kq4Z"), r.syntax.message);
});

test("model: pasted JSON literal key is a validation error whose messages do not echo it", () => {
  const relay = CATALOG.find((x) => x.id === "community-test-relay")!.doc;
  const text = JSON.stringify(relay, null, 2).replace('"live_{key}"', `"live_${KEY}"`);
  assert.notEqual(text, JSON.stringify(relay, null, 2));
  const r = checkServiceJson(text);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /secret/.test(e.message)), JSON.stringify(r.errors));
  for (const e of r.errors) assert.ok(!e.message.includes(KEY.slice(0, 12)), e.message);
  assert.equal(checkServiceJson(JSON.stringify(relay)).ok, true);
});

test("model: the inspector flags an edited field and keeps the others", () => {
  const cloud = CATALOG.find((c) => c.id === "example-srt-cloud")!.doc;
  const cfg = cfgFor(cloud);
  const view = computeView(cloud, cfg);
  assert.ok(view.ok);
  for (const f of FORMATS) {
    const forged = view.result.links[f];
    if (!forged.ok) continue;
    const same = inspect(cloud, cfg, view.result, f, forged.value);
    assert.equal(same.edited, false);
    assert.ok(same.rows.length > 0 && same.rows.every((r) => r.ok), f);
    assert.ok(same.parsed !== undefined, f);
  }
  const moblin = view.result.links.moblin;
  assert.ok(moblin.ok);
  const tampered = inspect(cloud, cfg, view.result, "moblin", moblin.value.replace(":9000", ":9001"));
  assert.equal(tampered.edited, true);
  assert.deepEqual(tampered.rows.filter((r) => !r.ok).map((r) => r.field), ["port"]);
  const otherKey = inspect(cloud, cfg, view.result, "srt", view.result.links.srt.ok ? view.result.links.srt.value.replace(KEY, "SomeoneElsesKey99") : "");
  assert.deepEqual(otherKey.rows.filter((r) => !r.ok).map((r) => r.field), ["key"]);
  const garbage = inspect(cloud, cfg, view.result, "larix", "not a link");
  assert.ok(garbage.rows.some((r) => !r.ok));
  assert.ok(garbage.parseError);
  assert.deepEqual(
    summarize(view.report).map((s) => s.format),
    FORMATS.filter((f) => view.result.links[f].ok),
  );
});

test("model: masking hides every spelling of the secrets and nothing else", () => {
  const key = "a/b c+d";
  const text = `raw=${key} enc=${encodeURIComponent(key)} twice=${encodeURIComponent(encodeURIComponent(key))} other=a/b`;
  const masked = maskText(text, [key]);
  assert.equal(masked, "raw=•••••• enc=•••••• twice=•••••• other=a/b");
  const segs = maskSegments(text, [key]);
  assert.equal(segs.map((s) => s.text).join(""), text, "segments reassemble the original");
  assert.equal(segs.filter((s) => s.secret).length, 3);
  assert.deepEqual(maskSegments("plain", []), [{ text: "plain", secret: false }]);
});

test("model: demo credentials are clearly fake and valid for every ingest", () => {
  const k = dummyKey(new Uint8Array(16).map((_, i) => i * 37));
  assert.match(k, /^demo_[0-9A-Za-z]{16}$/);
  const p = dummyPassphrase(new Uint8Array([1, 2, 3]));
  assert.match(p, /^demo(-[a-z]+){3}$/);
  assert.ok(p.length >= 10 && p.length <= 79);
});

test("model: QR codes for every QR-able output fit and are cached", () => {
  const cloud = CATALOG.find((c) => c.id === "example-srt-cloud")!.doc;
  const view = computeView(cloud, cfgFor(cloud));
  assert.ok(view.ok);
  for (const f of FORMATS) {
    const o: Forged = view.result.links[f];
    if (!o.ok || !FORMAT_INFO[f].qr) continue;
    const q = qrFor(o.value, f);
    assert.ok("svg" in q, f);
    assert.equal(qrFor(o.value, f), q, "cached");
  }
  assert.ok("error" in qrFor("x".repeat(3000), "too long"));
});

/* ------------------------------------------------------------------ the built page */

const html = readFileSync(join(ROOT, "dist", "link-forge.html"), "utf8");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
const cspMeta = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
const markup = html.replace(/<script>[\s\S]*?<\/script>/g, "").replace(/<style>[\s\S]*?<\/style>/g, "");
const sha = (s: string) => `'sha256-${createHash("sha256").update(s, "utf8").digest("base64")}'`;

test("dist: one inline script and one inline style, both pinned by hash in a strict CSP", () => {
  assert.equal(scripts.length, 1);
  assert.equal(styles.length, 1);
  assert.ok(cspMeta, "CSP meta present");
  const head = html.slice(0, html.indexOf("<style>"));
  assert.ok(head.indexOf("Content-Security-Policy") < head.indexOf("<title>"), "CSP comes before anything it governs");
  const directives = new Map(cspMeta[1].split(/;\s*/).map((d) => [d.split(" ")[0], d.split(" ").slice(1).join(" ")]));
  assert.equal(directives.get("default-src"), "'none'");
  assert.equal(directives.get("script-src"), sha(scripts[0]));
  assert.equal(directives.get("style-src"), sha(styles[0]));
  assert.equal(directives.get("connect-src"), "'none'");
  assert.equal(directives.get("base-uri"), "'none'");
  assert.equal(directives.get("form-action"), "'none'");
  assert.ok(!cspMeta[1].includes("unsafe"), "no unsafe-inline / unsafe-eval");
});

test("dist: no external resources, no inline handlers or style attributes", () => {
  assert.ok(!/\s(src|srcset|action|formaction|poster|background)=/i.test(markup), "no resource attributes");
  assert.deepEqual([...markup.matchAll(/<link [^>]*>/g)].map((m) => m[0]), ['<link rel="icon" href="data:,">']);
  assert.ok(!/\shref="(?!#|data:)/.test(markup), "links only to fragments");
  assert.ok(!/\son[a-z]+=/i.test(markup), "no inline event handlers");
  assert.ok(!/\sstyle=/i.test(markup), "no style attributes (CSP would block them)");
  assert.ok(!/@import|url\(/i.test(styles[0]), "stylesheet loads nothing");
  assert.ok(!/javascript:/i.test(html));
});

test("dist: the bundle has no network APIs and only expected URL strings", () => {
  const js = scripts[0];
  for (const api of ["fetch(", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon", "importScripts", "new Worker", "import(", "eval(", "new Function"]) {
    assert.ok(!js.includes(api), `bundle mentions ${api}`);
  }
  const urls = [...js.matchAll(/https?:\/\/[^\s"'`\\)<>,;]+/g)].map((m) => m[0]);
  const allowed = [
    /^https?:\/\/\{host\}/, // templates
    /^https:\/\/[a-z0-9.-]+\.example\.(org|invalid)(\/|$)/, // synthetic catalog
    /^https:\/\/example\.org/,
    /^https:\/\/json-schema\.org\/draft\/2020-12\/schema$/, // $schema identifier
    /^https:\/\/irlcommons\.org\/schemas\/stream-service\/v0\.json$/, // $id identifier
    /^http:\/\/www\.w3\.org\/2000\/svg$/, // SVG namespace
    /^https:\/\/\(\?:/, // a regex in the schema
    /^https?:\/\/$/,
  ];
  const unexpected = [...new Set(urls)].filter((u) => !allowed.some((re) => re.test(u)));
  assert.deepEqual(unexpected, []);
});

test("dist: only the theme choice touches storage; credentials never do", () => {
  const js = scripts[0];
  const writes = [...js.matchAll(/localStorage\.setItem\(([^,]+),/g)].map((m) => m[1]);
  assert.equal(writes.length, 1);
  assert.ok(!/sessionStorage|indexedDB|document\.cookie/.test(js));
  assert.match(js, /link-forge-theme/);
});

test("dist: the badge, theme toggle and inspector are in the page", () => {
  assert.match(markup, /Local only: never written to service JSON/);
  for (const t of ["auto", "light", "dark"]) assert.match(markup, new RegExp(`data-theme-set="${t}"`));
  assert.match(markup, /id="panel-inspect"/);
  assert.match(markup, /name="viewport" content="width=device-width, initial-scale=1"/);
  assert.match(styles[0], /prefers-color-scheme: dark/);
  assert.match(styles[0], /:root\[data-theme="dark"\]/);
});

const bun = spawnSync("bun", ["--version"], { encoding: "utf8" });
test("dist: matches a fresh build of the sources", { skip: bun.status !== 0 ? "bun not on PATH" : false }, () => {
  const r = spawnSync("bun", ["scripts/build-workbench.ts", "--check"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" },
    timeout: 60_000,
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
});
