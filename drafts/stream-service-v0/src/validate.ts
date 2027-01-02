/**
 * validateService(): the JSON Schema, then the rules a schema can't express
 * (template syntax, key placement, ids, ranges, transport security) and the
 * secret scan. Producer mode is strict; reader mode turns unknown fields into
 * warnings, as stream-status readers do, but never relaxes the secret rules.
 */
import schemaJson from "../schema/stream-service-v0.schema.json" with { type: "json" };
import { Validator, type Schema } from "./jsonschema.ts";
import { redactText, scanForSecrets } from "./secrets.ts";
import { parseTemplate, TemplateError } from "./rfc6570.ts";
import type { ServiceDoc } from "./types.ts";

export interface Problem {
  readonly path: string;
  readonly layer: "schema" | "rules";
  readonly code: string;
  readonly message: string;
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly errors: readonly Problem[];
  readonly warnings: readonly Problem[];
}

export type ValidateMode = "producer" | "reader";

export const STREAM_SERVICE_SCHEMA = schemaJson as unknown as Schema;
export const TEMPLATE_VARIABLES = ["host", "key", "name", "region"] as const;

let cached: Validator | null = null;
export function schemaValidator(): Validator {
  cached ??= new Validator(STREAM_SERVICE_SCHEMA);
  return cached;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

interface TemplateSite {
  readonly path: string;
  readonly template: string;
  readonly kind: "url" | "streamid";
}

/** Every template string in a document, with its JSON Pointer. */
export function templateSites(doc: unknown): TemplateSite[] {
  if (!isObj(doc)) return [];
  const sites: TemplateSite[] = [];
  const push = (path: string, v: unknown, kind: TemplateSite["kind"]) => {
    const s = str(v);
    if (s !== undefined) sites.push({ path, template: s, kind });
  };
  arr(doc.ingest).forEach((ing, i) => {
    if (!isObj(ing)) return;
    push(`/ingest/${i}/url`, ing.url, "url");
    if (isObj(ing.srt)) push(`/ingest/${i}/srt/streamid`, ing.srt.streamid, "streamid");
  });
  arr(doc.outputs).forEach((out, i) => {
    if (!isObj(out)) return;
    push(`/outputs/${i}/url`, out.url, "url");
    if (isObj(out.srt)) push(`/outputs/${i}/srt/streamid`, out.srt.streamid, "streamid");
  });
  arr(doc.stats).forEach((st, i) => {
    if (!isObj(st)) return;
    push(`/stats/${i}/url`, st.url, "url");
    push(`/stats/${i}/publisher`, st.publisher, "streamid");
  });
  if (isObj(doc.status)) push("/status/url", doc.status.url, "url");
  return sites;
}

function usesVar(template: string, name: string): boolean {
  try {
    return parseTemplate(template).some((p) => p.kind === "expression" && p.vars.some((v) => v.name === name));
  } catch {
    return false;
  }
}

function rules(doc: Obj): Problem[] {
  const out: Problem[] = [];
  const err = (path: string, code: string, message: string) => out.push({ path, layer: "rules", code, message: `${code}: ${message}` });
  const hosted = doc.deployment === "hosted";
  const authKey = isObj(doc.auth) ? str(doc.auth.key) : undefined;

  // Templates: RFC 6570 syntax, the variable vocabulary, no reserved expansion or modifiers.
  for (const site of templateSites(doc)) {
    let parts;
    try {
      parts = parseTemplate(site.template);
    } catch (e) {
      err(site.path, "template", e instanceof TemplateError ? e.message : String(e));
      continue;
    }
    for (const part of parts) {
      if (part.kind !== "expression") continue;
      if (part.operator === "+" || part.operator === "#") {
        err(site.path, "template", `${part.raw} uses reserved expansion; a key's '/', '?' or '#' could change the URL`);
      }
      for (const v of part.vars) {
        if (!(TEMPLATE_VARIABLES as readonly string[]).includes(v.name)) {
          err(site.path, "template", `unknown variable '${v.name}' (allowed: ${TEMPLATE_VARIABLES.join(", ")})`);
        }
        if (v.prefix > 0 || v.explode) err(site.path, "template", `modifier on '${v.name}' is not allowed`);
        if (v.name === "region" && !hosted) err(site.path, "template", "{region} needs a hosted deployment with regions");
      }
    }
    if (authKey === "none" && usesVar(site.template, "key")) {
      err(site.path, "key", "{key} is used but auth.key is 'none'");
    }
  }

  // Key placement: the declared key_in and the templates must agree.
  arr(doc.ingest).forEach((ing, i) => {
    if (!isObj(ing)) return;
    const keyIn = str(ing.key_in);
    if (authKey && keyIn) {
      if (authKey === "none" && keyIn !== "none") err(`/ingest/${i}/key_in`, "key", `key_in is '${keyIn}' but auth.key is 'none'`);
      if (authKey !== "none" && keyIn === "none") err(`/ingest/${i}/key_in`, "key", `key_in is 'none' but auth.key is '${authKey}'`);
    }
    const sid = isObj(ing.srt) ? str(ing.srt.streamid) : undefined;
    if (sid && keyIn !== "streamid" && usesVar(sid, "key")) {
      err(`/ingest/${i}/srt/streamid`, "key", `{key} is in the stream ID but key_in is '${keyIn ?? "unset"}'`);
    }
    const url = str(ing.url);
    if (url && (keyIn === "streamid" || keyIn === "bearer" || keyIn === "passphrase" || keyIn === "none") && usesVar(url, "key")) {
      err(`/ingest/${i}/url`, "key", `{key} is in the URL but key_in is '${keyIn}'`);
    }
    for (const range of [isObj(ing.srt) ? ing.srt.latency_ms : undefined, isObj(ing.rist) ? ing.rist.buffer_ms : undefined]) {
      if (!isObj(range)) continue;
      const { min, max, default: def } = range as { min?: number; max?: number; default?: number };
      const where = `/ingest/${i}/${isObj(ing.srt) && range === ing.srt.latency_ms ? "srt/latency_ms" : "rist/buffer_ms"}`;
      if (typeof min === "number" && typeof max === "number" && min > max) err(where, "range", `min ${min} is above max ${max}`);
      if (typeof def === "number" && typeof min === "number" && def < min) err(where, "range", `default ${def} is below min ${min}`);
      if (typeof def === "number" && typeof max === "number" && def > max) err(where, "range", `default ${def} is above max ${max}`);
    }
  });

  // Ids: unique, and references resolve.
  const regionIds = arr(doc.regions).filter(isObj).map((r) => str(r.id)).filter((x): x is string => !!x);
  const dupes = (ids: string[]) => ids.filter((x, i) => ids.indexOf(x) !== i);
  for (const d of new Set(dupes(regionIds))) err("/regions", "ids", `duplicate region id '${d}'`);
  const ingestIds = arr(doc.ingest).filter(isObj).map((r) => str(r.id)).filter((x): x is string => !!x);
  for (const d of new Set(dupes(ingestIds))) err("/ingest", "ids", `duplicate ingest id '${d}'`);
  for (const list of ["ingest", "outputs", "stats"] as const) {
    arr(doc[list]).forEach((item, i) => {
      if (!isObj(item)) return;
      for (const ref of arr(item.regions)) {
        if (typeof ref === "string" && !regionIds.includes(ref)) err(`/${list}/${i}/regions`, "ids", `unknown region '${ref}'`);
      }
    });
  }

  // URL port bounds: ports must be in 1..65535.
  for (const site of templateSites(doc)) {
    if (site.kind !== "url") continue;
    const pm = /^[a-z][a-z0-9+.-]*:\/\/(?:\{host\}|[^/?#:]+):([0-9]+)(?:[/?]|$)/i.exec(site.template);
    if (pm) {
      const port = Number(pm[1]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        err(site.path, "port", `port ${pm[1]} is outside 1-65535`);
      }
    }
  }

  // Transport security: a hosted service publishes https endpoints only.
  if (hosted) {
    for (const site of templateSites(doc)) {
      if (site.kind === "url" && site.template.startsWith("http://")) {
        err(site.path, "insecure", "http:// is only allowed for self-hosted deployments");
      }
    }
  }
  return out;
}

/** Validate a stream-service document. */
export function validateService(doc: unknown, opts: { readonly mode?: ValidateMode } = {}): ValidationResult {
  const mode = opts.mode ?? "producer";
  const errors: Problem[] = [];
  const warnings: Problem[] = [];
  for (const e of schemaValidator().validate(doc)) {
    const p: Problem = { path: e.path, layer: "schema", code: e.keyword, message: redactText(e.message) };
    if (mode === "reader" && e.keyword === "additionalProperties") warnings.push({ ...p, message: `ignored unknown field: ${e.message}` });
    else errors.push(p);
  }
  if (isObj(doc)) errors.push(...rules(doc).map((p) => ({ ...p, message: redactText(p.message) })));
  for (const f of scanForSecrets(doc)) errors.push({ path: f.path, layer: "rules", code: "secret", message: redactText(f.message) });
  return { ok: errors.length === 0, errors, warnings };
}

/** Throw unless the document is valid; returns it typed. */
export function assertService(doc: unknown, opts: { readonly mode?: ValidateMode } = {}): ServiceDoc {
  const r = validateService(doc, opts);
  if (!r.ok) {
    const lines = r.errors.slice(0, 8).map((e) => `  ${e.path || "/"}: ${e.message}`);
    throw new Error(`invalid stream-service document:\n${lines.join("\n")}`);
  }
  return doc as ServiceDoc;
}

/** One line per problem, for CLIs and the workbench. */
export function formatProblems(problems: readonly Problem[]): string[] {
  return problems.map((p) => `${p.path || "/"} [${p.layer}] ${p.message}`);
}
