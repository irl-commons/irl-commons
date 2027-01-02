#!/usr/bin/env node
/**
 * stream-service v0 command line.
 *
 *   node src/cli.ts validate <file...> [--reader]
 *   node src/cli.ts forge <service.json> [options] [--format F] [--json] [--roundtrip]
 *   node src/cli.ts diag <service.json> [options]
 *   node src/cli.ts parse <link | file | ->
 *   node src/cli.ts discover <origin> [--allow-insecure-loopback] [--assume-origin URL]
 *   node src/cli.ts qr <text | -> [--ecc L|M|Q|H]
 *   node src/cli.ts catalog [dir]
 *   node src/cli.ts fixtures test [dir]
 *
 * Forge options: --region R --ingest ID|PROTOCOL --host H --name N --label L
 * --latency MS --srt-url-latency none|ms|us. The key comes from an environment
 * variable (--key-env NAME, default STREAM_SERVICE_KEY) or the first line of
 * stdin (--key-stdin); the SRT passphrase from --passphrase-env NAME (default
 * STREAM_SERVICE_PASSPHRASE). Keys are never taken from the command line,
 * where shell history and process lists would keep them.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateService, formatProblems } from "./validate.ts";
import { forgeLinks, ForgeError, FORMATS, type FormatId, type UserConfig } from "./forge.ts";
import { diagnosticExport } from "./redact.ts";
import { redactText } from "./secrets.ts";
import { parseAny, ParseError } from "./parsers.ts";
import { discover } from "./discovery.ts";
import { encodeText, toSvg, type Ecc } from "./qr.ts";
import { runFixtures } from "./fixtures.ts";
import { roundTrip } from "./roundtrip.ts";
import type { ServiceDoc } from "./types.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

interface Args {
  readonly positional: string[];
  readonly flags: Map<string, string | true>;
}

const VALUE_FLAGS = new Set([
  "region", "ingest", "host", "name", "label", "latency", "format", "key-env", "passphrase-env", "assume-origin", "ecc", "srt-url-latency",
]);

/** Checked before anything else, so a usage error can never come first and echo a value. */
const SECRET_FLAGS = new Set(["key", "passphrase", "stream-key", "streamkey", "secret", "token", "password"]);

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "-") positional.push(a);
    else if (a.startsWith("--")) {
      const [name, inline] = a.slice(2).split(/=(.*)/s, 2);
      if (SECRET_FLAGS.has(name)) {
        fail(`--${name} is refused: command lines end up in shell history and process lists. Use --key-env NAME, --passphrase-env NAME or --key-stdin.`);
      }
      if (VALUE_FLAGS.has(name)) {
        const v = inline ?? argv[++i];
        if (v === undefined) fail(`--${name} needs a value`);
        flags.set(name, v);
      } else flags.set(name, inline ?? true);
    } else positional.push(a);
  }
  return { positional, flags };
}

function fail(msg: string, code = 2): never {
  process.stderr.write(`error: ${msg}\n`);
  process.exit(code);
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(path === "-" ? readFileSync(0, "utf8") : readFileSync(path, "utf8"));
  } catch (e) {
    fail(`${path}: ${(e as Error).message}`);
  }
}

/** A fixture file wraps the document as {description, service}; accept both. */
function unwrap(json: unknown): unknown {
  if (json && typeof json === "object" && "service" in json && "description" in json) return (json as { service: unknown }).service;
  return json;
}

function str(flags: Args["flags"], name: string): string | undefined {
  const v = flags.get(name);
  return typeof v === "string" ? v : undefined;
}

function userConfig(flags: Args["flags"]): UserConfig {
  let key: string | undefined;
  if (flags.has("key-stdin")) key = readFileSync(0, "utf8").split(/\r?\n/)[0];
  else key = process.env[str(flags, "key-env") ?? "STREAM_SERVICE_KEY"];
  const passphrase = process.env[str(flags, "passphrase-env") ?? "STREAM_SERVICE_PASSPHRASE"];
  const latency = str(flags, "latency");
  const unit = str(flags, "srt-url-latency");
  if (unit && !["none", "ms", "us"].includes(unit)) fail("--srt-url-latency is none, ms or us");
  return {
    key,
    passphrase: passphrase || undefined,
    region: str(flags, "region"),
    ingest: str(flags, "ingest"),
    host: str(flags, "host"),
    name: str(flags, "name"),
    label: str(flags, "label"),
    latencyMs: latency !== undefined ? Number(latency) : undefined,
    srtUrlLatency: unit as UserConfig["srtUrlLatency"],
  };
}

function mask(value: string, secrets: (string | undefined)[]): string {
  let out = value;
  for (const s of secrets) {
    if (!s) continue;
    for (const form of [s, encodeURIComponent(s), encodeURIComponent(encodeURIComponent(s))]) out = out.split(form).join("•".repeat(8));
  }
  return out;
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  const { positional, flags } = parseArgs(rest);
  switch (cmd) {
    case "validate": {
      if (positional.length === 0) fail("validate <file...>");
      let bad = 0;
      for (const f of positional) {
        const r = validateService(unwrap(readJson(f)), { mode: flags.has("reader") ? "reader" : "producer" });
        if (r.ok) console.log(`ok    ${f}${r.warnings.length ? ` (${r.warnings.length} warnings)` : ""}`);
        else {
          bad += 1;
          console.log(`FAIL  ${f}`);
          for (const line of formatProblems(r.errors)) console.log(`      ${line}`);
        }
        for (const line of formatProblems(r.warnings)) console.log(`      warning ${line}`);
      }
      return bad ? 1 : 0;
    }
    case "forge":
    case "diag": {
      if (positional.length !== 1) fail(`${cmd} <service.json> [options]`);
      const doc = unwrap(readJson(positional[0])) as ServiceDoc;
      const cfg = userConfig(flags);
      if (cmd === "diag") {
        console.log(JSON.stringify(diagnosticExport(doc, cfg), null, 2));
        return 0;
      }
      const result = forgeLinks(doc, cfg);
      const only = str(flags, "format") as FormatId | undefined;
      if (only && !FORMATS.includes(only)) fail(`--format is one of ${FORMATS.join(", ")}`);
      if (flags.has("json")) {
        const links = Object.fromEntries(FORMATS.filter((f) => !only || f === only).map((f) => [f, result.links[f]]));
        console.log(JSON.stringify({ service: result.service, region: result.region?.id ?? null, host: result.host, ingest: result.ingest.id ?? result.ingest.protocol, links, warnings: result.warnings }, null, 2));
      } else {
        for (const f of FORMATS) {
          if (only && f !== only) continue;
          const o = result.links[f];
          if (only) {
            if (!o.ok) fail(`${f}: ${o.reason}`, 1);
            console.log(o.value);
            continue;
          }
          console.log(`## ${f}${o.ok ? ` (${o.confidence})` : " (not applicable)"}`);
          console.log(o.ok ? o.value : o.reason);
          console.log();
        }
        for (const w of result.warnings) process.stderr.write(`warning: ${w}\n`);
      }
      if (flags.has("roundtrip")) {
        const report = roundTrip(doc, cfg, result);
        for (const r of report.rows) {
          const show = (v: string) => (r.secret ? mask(v, [cfg.key, cfg.passphrase]) : v);
          process.stderr.write(`${r.ok ? "ok  " : "FAIL"} ${r.format}.${r.field}: ${show(r.actual)}${r.ok ? "" : ` (expected ${show(r.expected)})`}\n`);
        }
        return report.ok ? 0 : 1;
      }
      return 0;
    }
    case "parse": {
      if (positional.length !== 1) fail("parse <link | file | ->");
      const arg = positional[0];
      let text = arg;
      if (arg === "-") text = readFileSync(0, "utf8");
      else if (!/^[a-z]+:\/\//.test(arg) && !arg.trim().startsWith("{") && !arg.trim().startsWith("[")) text = readFileSync(arg, "utf8");
      console.log(JSON.stringify(parseAny(text), null, 2));
      return 0;
    }
    case "discover": {
      if (positional.length !== 1) fail("discover <origin>");
      const r = await discover(positional[0], {
        allowInsecureLoopback: flags.has("allow-insecure-loopback"),
        assumeOrigin: str(flags, "assume-origin"),
      });
      console.log(JSON.stringify({ ok: r.ok, url: r.url, status: r.status, errors: r.errors, warnings: r.warnings, id: r.doc?.id, cache: r.cache }, null, 2));
      return r.ok ? 0 : 1;
    }
    case "qr": {
      if (positional.length !== 1) fail("qr <text | ->");
      const text = positional[0] === "-" ? readFileSync(0, "utf8").replace(/\r?\n$/, "") : positional[0];
      const ecc = (str(flags, "ecc") ?? "M") as Ecc;
      if (!["L", "M", "Q", "H"].includes(ecc)) fail("--ecc is L, M, Q or H");
      console.log(toSvg(encodeText(text, ecc)));
      return 0;
    }
    case "catalog": {
      const dir = positional[0] ?? join(ROOT, "catalog");
      let bad = 0;
      for (const f of readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "index.json").sort()) {
        const doc = readJson(join(dir, f)) as ServiceDoc;
        const r = validateService(doc);
        if (!r.ok) bad += 1;
        const ingest = (doc.ingest ?? []).map((i) => i.id ?? i.protocol).join(", ");
        console.log(`${r.ok ? "ok  " : "FAIL"} ${doc.id.padEnd(24)} ${doc.deployment.padEnd(11)} ${doc.published_by.padEnd(11)} ${ingest}`);
      }
      return bad ? 1 : 0;
    }
    case "fixtures": {
      if (positional[0] !== "test") fail("fixtures test [dir]");
      const results = runFixtures(positional[1] ?? join(ROOT, "fixtures"));
      for (const r of results) if (!r.ok || flags.has("verbose")) console.log(`${r.ok ? "ok  " : "FAIL"} ${r.file}: ${r.detail}`);
      const failed = results.filter((r) => !r.ok).length;
      console.log(`${results.length - failed}/${results.length} fixtures pass`);
      return failed ? 1 : 0;
    }
    default:
      process.stderr.write(readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0].replace(/^#!.*\n\/\*\*\n/, "").replace(/^ \* ?/gm, "") + "\n");
      return cmd === undefined || cmd === "help" || cmd === "--help" ? 0 : 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    if (e instanceof ForgeError || e instanceof ParseError) fail(redactText(e.message), 1);
    if (e instanceof Error && /^invalid stream-service document/.test(e.message)) fail(redactText(e.message), 1);
    throw e;
  },
);
