/**
 * The workbench's view model: pure functions from (service document, user
 * config) to everything the page shows. No DOM here, so tests run it in Node.
 */
import selfhostSls from "../../catalog/selfhost-sls-srtla.json" with { type: "json" };
import selfhostMediamtx from "../../catalog/selfhost-mediamtx.json" with { type: "json" };
import srtCloud from "../../catalog/example-srt-cloud.json" with { type: "json" };
import ristFallback from "../../catalog/example-rist-fallback.json" with { type: "json" };
import whipEdge from "../../catalog/example-whip-edge.json" with { type: "json" };
import testRelay from "../../catalog/community-test-relay.json" with { type: "json" };
import { validateService, type Problem } from "../validate.ts";
import { forgeLinks, ForgeError, FORMATS, type ForgeResult, type FormatId, type Forged, type UserConfig } from "../forge.ts";
import { roundTrip, type RoundTripRow, type RoundTripReport } from "../roundtrip.ts";
import { diagnosticExport } from "../redact.ts";
import { renderWellKnown } from "../discovery.ts";
import { parseAny } from "../parsers.ts";
import { containsKey, keyForms, redactText } from "../secrets.ts";
import { templateVariables } from "../rfc6570.ts";
import { encodeText, toSvg, QrError } from "../qr.ts";
import type { Ingest, Need, ServiceDoc } from "../types.ts";

export interface CatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly deployment: ServiceDoc["deployment"];
  readonly published_by: ServiceDoc["published_by"];
  readonly protocols: readonly string[];
  readonly doc: ServiceDoc;
}

export const CATALOG: readonly CatalogEntry[] = [selfhostSls, selfhostMediamtx, srtCloud, ristFallback, whipEdge, testRelay].map((raw) => {
  const doc = raw as unknown as ServiceDoc;
  return {
    id: doc.id,
    name: doc.name,
    summary: doc.summary ?? "",
    deployment: doc.deployment,
    published_by: doc.published_by,
    protocols: [...new Set(doc.ingest.map((i) => (i.generation ? `${i.protocol} (${i.generation})` : i.protocol)))],
    doc,
  };
});

export const FORMAT_INFO: Readonly<Record<FormatId, { readonly title: string; readonly what: string; readonly qr: boolean }>> = {
  moblin: { title: "Moblin", what: "moblin:// deep link that adds the stream to Moblin's stream list.", qr: true },
  larix: { title: "Larix Broadcaster", what: "Larix Grove larix://set/v1 link that imports one connection.", qr: true },
  srt: { title: "SRT / SRTLA URL", what: "Caller URL with the stream ID (and passphrase) as URL options.", qr: true },
  noalbs: { title: "NOALBS", what: "Stanza for switcher.streamServers in NOALBS's config.json.", qr: false },
  irlwhatever: { title: "IRLWhatever-style import", what: "Generic encoder import link: name, URL, latency.", qr: true },
  generic: { title: "Generic payload", what: "Self-describing private JSON for any other tool.", qr: true },
};

export const CONFIDENCE_INFO: Readonly<Record<string, string>> = {
  "source-checked": "Checked line by line against the app's source code",
  spec: "Follows a published specification",
  "recalled-docs": "From the maker's public docs; not checked against source here",
  assumed: "No public spec; shape assumed, verify before relying on it",
};

/* ------------------------------------------------------------------ JSON editor */

export interface JsonCheck {
  readonly ok: boolean;
  readonly doc?: ServiceDoc;
  readonly syntax?: { readonly message: string; readonly line: number; readonly column: number };
  readonly errors: readonly Problem[];
  readonly warnings: readonly Problem[];
}

/** Line and column (1-based) of a UTF-16 offset. */
export function lineColumn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, Math.max(0, Math.min(offset, text.length)));
  const lines = before.split("\n");
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

/** Locate the first syntax error offset in invalid JSON (for engines whose JSON.parse omits a position). */
function findJsonErrorOffset(text: string): number {
  let i = 0;
  const n = text.length;
  const ws = () => {
    while (i < n && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r")) i++;
  };
  const str = (): boolean => {
    if (text[i] !== '"') return false;
    i++;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x22) { i++; return true; }
      if (c === 0x5c) {
        i++;
        if (i >= n) return false;
        const e = text[i];
        if (e === "u") {
          if (!/^[0-9a-fA-F]{4}/.test(text.slice(i + 1, i + 5))) return false;
          i += 5;
        } else if ('"\\/bfnrt'.includes(e)) {
          i++;
        } else {
          return false;
        }
      } else if (c < 0x20) {
        return false;
      } else {
        i++;
      }
    }
    return false;
  };
  const val = (depth: number): boolean => {
    if (depth > 200) return false;
    ws();
    if (i >= n) return false;
    const ch = text[i];
    if (ch === '"') return str();
    if (ch === "{") {
      i++;
      ws();
      if (text[i] === "}") { i++; return true; }
      while (true) {
        ws();
        if (!str()) return false;
        ws();
        if (text[i] !== ":") return false;
        i++;
        if (!val(depth + 1)) return false;
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "}") { i++; return true; }
        return false;
      }
    }
    if (ch === "[") {
      i++;
      ws();
      if (text[i] === "]") { i++; return true; }
      while (true) {
        if (!val(depth + 1)) return false;
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "]") { i++; return true; }
        return false;
      }
    }
    for (const kw of ["true", "false", "null"]) {
      if (text.startsWith(kw, i)) { i += kw.length; return true; }
    }
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (m) { i += m[0].length; return true; }
    return false;
  };
  if (val(0)) ws();
  return i;
}

/**
 * Parse and validate pasted service JSON. Engine syntax errors quote the input,
 * which may hold a secret someone pasted by mistake, so the quote is dropped
 * and the rest goes through the same redaction as validator messages.
 */
export function checkServiceJson(text: string): JsonCheck {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    const raw = (e as Error).message;
    const pos = /position (\d+)/.exec(raw);
    const lc = /line (\d+) column (\d+)/.exec(raw);
    const where = lc ? { line: Number(lc[1]), column: Number(lc[2]) } : pos ? lineColumn(text, Number(pos[1])) : lineColumn(text, findJsonErrorOffset(text));
    const message = redactText(
      raw
        .replace(/,? ?"[\s\S]*"(?: is not valid JSON)?$/, "")
        .replace(/ in JSON at position \d+(?: \(line \d+ column \d+\))?/, "")
        .replace(/^JSON(?:\.parse| Parse error): /, "")
        .trim() || "not valid JSON",
    );
    return { ok: false, syntax: { message, ...where }, errors: [], warnings: [] };
  }
  const v = validateService(doc);
  return { ok: v.ok, doc: v.ok ? (doc as ServiceDoc) : undefined, errors: v.errors, warnings: v.warnings };
}

/* ------------------------------------------------------------------ choices */

export interface Choice {
  readonly value: string;
  readonly label: string;
}

export interface Choices {
  readonly ingests: readonly Choice[];
  readonly ingest: Ingest;
  readonly ingestValue: string;
  /** Regions offering the chosen ingest (hosted), or empty (self-hosted). */
  readonly regions: readonly Choice[];
  readonly region?: string;
  readonly needsHost: boolean;
  readonly needsKey: boolean;
  readonly usesName: boolean;
  /** Whether a separate SRT passphrase applies; "key" when the key itself is the RIST/SRT secret. */
  readonly passphrase: Need | "key" | undefined;
  readonly latency?: { readonly min: number; readonly max: number; readonly default: number; readonly what: string };
}

export const ingestValue = (ing: Ingest): string => ing.id ?? ing.protocol;

export function ingestLabel(ing: Ingest): string {
  const proto = ing.protocol.toUpperCase() + (ing.generation ? ` (${ing.generation})` : "");
  return ing.label && ing.label.toUpperCase() !== proto ? `${proto} · ${ing.label}` : proto;
}

/** What the connection form offers for a document, given the current picks (which may be stale). */
export function choices(doc: ServiceDoc, wantIngest?: string, wantRegion?: string): Choices {
  const ingests = doc.ingest.map((ing) => ({ value: ingestValue(ing), label: ingestLabel(ing) }));
  const ingest = doc.ingest.find((i) => ingestValue(i) === wantIngest) ?? doc.ingest[0];
  const hosted = doc.deployment === "hosted";
  const regions = hosted
    ? (doc.regions ?? []).filter((r) => !ingest.regions || ingest.regions.includes(r.id)).map((r) => ({ value: r.id, label: `${r.label} (${r.host})` }))
    : [];
  const region = hosted ? (regions.find((r) => r.value === wantRegion) ?? regions[0])?.value : undefined;
  const isSrt = ingest.protocol === "srt" || ingest.protocol === "srtla";
  const range = isSrt ? ingest.srt?.latency_ms : ingest.protocol === "rist" ? ingest.rist?.buffer_ms : undefined;
  const templates = [ingest.url, ingest.srt?.streamid ?? ""];
  return {
    ingests,
    ingest,
    ingestValue: ingestValue(ingest),
    regions,
    region,
    needsHost: !hosted,
    needsKey: doc.auth.key !== "none",
    usesName: templates.some((t) => t !== "" && templateVariables(t).includes("name")),
    passphrase: ingest.key_in === "passphrase" ? "key" : isSrt ? (ingest.srt?.passphrase ?? "none") : undefined,
    latency: range
      ? { min: range.min ?? 0, max: range.max ?? Math.max(range.default * 4, 8000), default: range.default, what: isSrt ? "SRT latency" : "RIST buffer" }
      : undefined,
  };
}

/* ------------------------------------------------------------------ the view */

export interface LeakCheck {
  readonly target: string;
  readonly detail: string;
  readonly state: "clean" | "leak" | "skipped";
}

export type View =
  | {
      readonly ok: true;
      readonly result: ForgeResult;
      readonly report: RoundTripReport;
      readonly serviceJson: string;
      readonly wellKnown: { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string };
      readonly diagnostics: { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string };
      readonly leaks: readonly LeakCheck[];
    }
  | { readonly ok: false; readonly error: string };

/** Below this length a secret matches ordinary text by chance, so leak scans skip it. */
export const SCAN_MIN = 8;

export function secretsOf(cfg: UserConfig): string[] {
  return [cfg.key, cfg.passphrase].filter((s): s is string => typeof s === "string" && s.length > 0);
}

function leakCheck(target: string, text: string, secrets: readonly string[]): LeakCheck {
  const scannable = secrets.filter((s) => s.length >= SCAN_MIN);
  if (secrets.length === 0) return { target, detail: "no key entered", state: "skipped" };
  if (scannable.length === 0) return { target, detail: `secrets shorter than ${SCAN_MIN} characters are not scanned`, state: "skipped" };
  const hit = scannable.some((s) => containsKey(text, s));
  const kib = `${(text.length / 1024).toFixed(1)} KiB scanned`;
  return hit
    ? { target, detail: `${kib}: contains a form of a secret you entered`, state: "leak" }
    : { target, detail: `${kib}: no raw, encoded or partial form of your ${scannable.length > 1 ? "key or passphrase" : "secret"}`, state: "clean" };
}

export function computeView(doc: ServiceDoc, cfg: UserConfig): View {
  let result: ForgeResult;
  try {
    result = forgeLinks(doc, cfg);
  } catch (e) {
    if (e instanceof ForgeError || /^invalid stream-service document/.test((e as Error).message)) return { ok: false, error: redactText((e as Error).message) };
    throw e;
  }
  const secrets = secretsOf(cfg);
  const report = roundTrip(doc, cfg, result);
  const serviceJson = JSON.stringify(doc, null, 2);
  let wellKnown: Extract<View, { ok: true }>["wellKnown"];
  try {
    wellKnown = { ok: true, text: renderWellKnown(doc) };
  } catch (e) {
    wellKnown = { ok: false, reason: (e as Error).message };
  }
  let diagnostics: Extract<View, { ok: true }>["diagnostics"];
  try {
    diagnostics = { ok: true, text: JSON.stringify(diagnosticExport(doc, cfg), null, 2) };
  } catch (e) {
    diagnostics = { ok: false, reason: (e as Error).message };
  }
  const leaks: LeakCheck[] = [leakCheck("Service JSON", serviceJson, secrets)];
  if (wellKnown.ok) leaks.push(leakCheck(".well-known output", wellKnown.text, secrets));
  if (diagnostics.ok) leaks.push(leakCheck("Diagnostic export", diagnostics.text, secrets));
  leaks.push(leakCheck(`Catalog (${CATALOG.length} files)`, CATALOG.map((c) => JSON.stringify(c.doc, null, 2)).join("\n"), secrets));
  return { ok: true, result, report, serviceJson, wellKnown, diagnostics, leaks };
}

/* ------------------------------------------------------------------ inspector */

export interface Inspection {
  readonly rows: readonly RoundTripRow[];
  readonly parsed?: unknown;
  readonly parseError?: string;
  readonly edited: boolean;
}

/** Parse an (edited) link with the independent parsers and compare it with what was configured. */
export function inspect(doc: ServiceDoc, cfg: UserConfig, result: ForgeResult, format: FormatId, value: string): Inspection {
  const forged = result.links[format];
  if (!forged.ok) return { rows: [], parseError: forged.reason, edited: false };
  const edited = value !== forged.value;
  const swapped: Forged = { ...forged, value };
  const report = roundTrip(doc, cfg, { ...result, links: { ...result.links, [format]: swapped } });
  const rows = report.rows.filter((r) => r.format === format);
  try {
    return { rows, parsed: parseAny(value), edited };
  } catch (e) {
    return { rows, parseError: (e as Error).message, edited };
  }
}

export function summarize(report: RoundTripReport): { format: FormatId; ok: number; total: number }[] {
  return FORMATS.filter((f) => !report.skipped.some((s) => s.format === f)).map((f) => {
    const rows = report.rows.filter((r) => r.format === f);
    return { format: f, ok: rows.filter((r) => r.ok).length, total: rows.length };
  });
}

/* ------------------------------------------------------------------ masking */

export interface Segment {
  readonly text: string;
  readonly secret: boolean;
}

/** Split text so every spelling of each secret is its own segment (for on-screen masking). */
export function maskSegments(text: string, secrets: readonly string[]): Segment[] {
  const forms = [...new Set(secrets.flatMap((s) => keyForms(s)))].sort((a, b) => b.length - a.length);
  if (forms.length === 0) return [{ text, secret: false }];
  const out: Segment[] = [];
  let plain = "";
  let i = 0;
  outer: while (i < text.length) {
    for (const f of forms) {
      if (text.startsWith(f, i)) {
        if (plain) out.push({ text: plain, secret: false });
        plain = "";
        out.push({ text: f, secret: true });
        i += f.length;
        continue outer;
      }
    }
    plain += text[i];
    i += 1;
  }
  if (plain) out.push({ text: plain, secret: false });
  return out;
}

export const MASK = "••••••";

export function maskText(text: string, secrets: readonly string[]): string {
  return maskSegments(text, secrets)
    .map((s) => (s.secret ? MASK : s.text))
    .join("");
}

/* ------------------------------------------------------------------ dummies and QR */

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** A demo key from random bytes: "demo_" and 16 base-62 characters. */
export function dummyKey(bytes: Uint8Array): string {
  let s = "demo_";
  for (let i = 0; i < 16; i += 1) s += BASE62[bytes[i % bytes.length] % 62];
  return s;
}

const WORDS = ["amber", "basil", "cedar", "delta", "ember", "fjord", "gravel", "harbor", "indigo", "juniper", "kelp", "lumen", "maple", "nectar", "orbit", "pepper"];

/** A demo SRT passphrase (10-79 characters) from random bytes. */
export function dummyPassphrase(bytes: Uint8Array): string {
  return ["demo", ...[0, 1, 2].map((i) => WORDS[bytes[i % bytes.length] % WORDS.length])].join("-");
}

const qrCache = new Map<string, { svg: string; version: number; ecc: string } | { error: string }>();

export function qrFor(text: string, title: string): { svg: string; version: number; ecc: string } | { error: string } {
  const k = `${title}\u0000${text}`;
  const hit = qrCache.get(k);
  if (hit) return hit;
  let out: { svg: string; version: number; ecc: string } | { error: string };
  try {
    const qr = encodeText(text, "M");
    out = { svg: toSvg(qr, { title }), version: qr.version, ecc: qr.ecc };
  } catch (e) {
    if (!(e instanceof QrError)) throw e;
    out = { error: "too long for a QR code" };
  }
  if (qrCache.size > 48) qrCache.clear();
  qrCache.set(k, out);
  return out;
}
