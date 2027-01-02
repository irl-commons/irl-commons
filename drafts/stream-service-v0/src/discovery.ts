/**
 * Reading a self-published description from https://<provider>/.well-known/stream-service
 * (RFC 8615): origin and TLS rules, no redirects, content type, size, schema
 * and secret checks, origin binding, and a cache that refreshes at most daily.
 *
 * Plain http:// is refused, except for loopback hosts when the caller passes
 * allowInsecureLoopback (the test suite's local server). That override never
 * applies to any other host.
 */
import { scanString } from "./secrets.ts";
import { validateService } from "./validate.ts";
import type { ServiceDoc } from "./types.ts";

export const WELL_KNOWN_PATH = "/.well-known/stream-service";
export const MEDIA_TYPES = ["application/json", "application/stream-service+json"] as const;
export const DEFAULT_MAX_BYTES = 64 * 1024;
export const MIN_TTL_S = 24 * 3600;
export const MAX_TTL_S = 7 * 24 * 3600;

/** Headers a provider should serve the file with. */
export const RECOMMENDED_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "public, max-age=86400",
  "Access-Control-Allow-Origin": "*",
} as const;

export class DiscoveryError extends Error {}

export interface ParsedOrigin {
  readonly origin: string;
  readonly scheme: "https" | "http";
  readonly host: string;
  readonly port: number | null;
  readonly loopback: boolean;
}

const LOOPBACK_HOST = ["local", "host"].join("");

/** True for the loopback name, 127.0.0.0/8 and ::1. */
export function isLoopback(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === LOOPBACK_HOST || h === "::1") return true;
  if (!/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return false;
  return h.split(".").every((p) => /^(?:0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
}

/** Accept "provider.example", "https://provider.example" or "https://provider.example/"; nothing else. */
export function parseOrigin(input: string, opts: { readonly allowInsecureLoopback?: boolean } = {}): ParsedOrigin {
  const text = /^[a-z][a-z0-9+.-]*:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`;
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(\/?)(\?[^#]*)?(#.*)?$/i.exec(text);
  if (!m) throw new DiscoveryError(`'${input}' is not an origin: give a host name, or https://host with no path`);
  const [, rawScheme, authority, , query, fragment] = m;
  if (query !== undefined || fragment !== undefined) throw new DiscoveryError("an origin has no query or fragment");
  if (authority.includes("@")) throw new DiscoveryError("an origin has no user info");
  const hp = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(authority);
  if (!hp) throw new DiscoveryError(`bad host '${authority}'`);
  const scheme = rawScheme.toLowerCase();
  const host = hp[1].toLowerCase();
  const loopback = isLoopback(host);
  if (scheme === "http") {
    if (!loopback) throw new DiscoveryError("stream-service descriptions are fetched over https only");
    if (!opts.allowInsecureLoopback) throw new DiscoveryError("http:// is refused; allowInsecureLoopback permits it for loopback test servers only");
  } else if (scheme !== "https") {
    throw new DiscoveryError(`scheme '${scheme}' is not https`);
  }
  const port = hp[2] !== undefined ? Number(hp[2]) : null;
  if (port !== null && (port < 1 || port > 65535)) throw new DiscoveryError(`port ${port} out of range`);
  const defaultPort = scheme === "https" ? 443 : 80;
  return {
    origin: `${scheme}://${host}${port !== null && port !== defaultPort ? ":" + port : ""}`,
    scheme: scheme as "https" | "http",
    host,
    port,
    loopback,
  };
}

export function wellKnownUrl(origin: ParsedOrigin): string {
  return origin.origin + WELL_KNOWN_PATH;
}

/**
 * Registrable domain, approximately: the last two labels, or three under a
 * small built-in list of multi-label suffixes (including example.org-style
 * test domains, so synthetic providers each get their own). Not the Public
 * Suffix List; a production reader should use it.
 */
const SUFFIXES = new Set(["co.uk", "org.uk", "ac.uk", "com.au", "net.au", "co.jp", "com.br", "example.org", "example.com", "example.net", "example.invalid"]);
export function registrableDomain(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".");
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = labels.slice(-2).join(".");
  return SUFFIXES.has(lastTwo) ? labels.slice(-3).join(".") : lastTwo;
}

function hostOf(url: string): string | null {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#:]+)/i.exec(url);
  return m ? m[1].toLowerCase() : null;
}

/** Literal hosts in the document that aren't on the origin's registrable domain (templates with {host} are skipped). */
export function originBindingWarnings(doc: ServiceDoc, originHost: string): string[] {
  const want = registrableDomain(originHost);
  const out: string[] = [];
  const check = (where: string, host: string | null) => {
    if (!host || host.includes("{")) return;
    if (registrableDomain(host) !== want) out.push(`origin: ${where} points at ${host}, not ${want}; readers should flag it`);
  };
  doc.regions?.forEach((r) => check(`region ${r.id}`, r.host));
  doc.ingest.forEach((ing, i) => check(`ingest[${i}]`, hostOf(ing.url)));
  doc.outputs?.forEach((o, i) => check(`outputs[${i}]`, hostOf(o.url)));
  if (doc.docs) check("docs", hostOf(doc.docs));
  if (doc.auth.get_key) check("auth.get_key", hostOf(doc.auth.get_key));
  doc.sources?.forEach((s, i) => check(`sources[${i}]`, hostOf(s.url)));
  doc.stats?.forEach((s, i) => check(`stats[${i}]`, hostOf(s.url)));
  if (doc.status) check("status", hostOf(doc.status.url));
  doc.control?.forEach((c, i) => check(`control[${i}]`, hostOf(c.docs)));
  doc.limits?.plans?.forEach((p, i) => check(`limits.plans[${i}]`, hostOf(p.docs)));
  return out;
}

export interface CacheInfo {
  readonly ttlSeconds: number;
  /** False when the provider sent no-store: keep it in memory for this session only. */
  readonly persist: boolean;
  readonly etag?: string;
  readonly lastModified?: string;
  readonly freshUntil: number;
}

/** Caching: honour max-age within [1 day, 7 days]: refresh at most daily, never per stream. */
export function cachePolicy(headers: Headers, nowMs: number): { cache: CacheInfo; warnings: string[] } {
  const warnings: string[] = [];
  const cc = (headers.get("cache-control") ?? "").toLowerCase();
  const directives = new Map<string, string | true>();
  for (const part of cc.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [k, v] = part.split("=");
    directives.set(k.trim(), v === undefined ? true : v.trim().replace(/^"|"$/g, ""));
  }
  let ttl = MIN_TTL_S;
  if (!cc) warnings.push("cache: no Cache-Control header; caching for 24 h");
  const maxAge = directives.get("max-age");
  if (typeof maxAge === "string" && /^\d+$/.test(maxAge)) {
    const n = Number(maxAge);
    ttl = Math.min(MAX_TTL_S, Math.max(MIN_TTL_S, n));
    if (n < MIN_TTL_S) warnings.push(`cache: max-age=${n} is below 24 h; readers refresh at most daily`);
    if (n > MAX_TTL_S) warnings.push(`cache: max-age=${n} is above 7 days; capped so stale facts get rechecked`);
  }
  const persist = !directives.has("no-store");
  if (!persist) warnings.push("cache: no-store; kept in memory for this session only");
  if (directives.has("no-cache")) warnings.push("cache: no-cache; revalidated with the validators below once the 24 h floor passes");
  const etag = headers.get("etag") ?? undefined;
  const lastModified = headers.get("last-modified") ?? undefined;
  if (!etag && !lastModified) warnings.push("cache: no ETag or Last-Modified; refreshes download the whole file");
  return { cache: { ttlSeconds: ttl, persist, etag, lastModified, freshUntil: nowMs + ttl * 1000 }, warnings };
}

export interface DiscoveryResult {
  readonly ok: boolean;
  readonly url: string;
  readonly status: number | null;
  readonly source: "network" | "revalidated" | "cache" | "none";
  readonly doc?: ServiceDoc;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly cache?: CacheInfo;
}

interface CacheEntry {
  readonly doc: ServiceDoc;
  readonly cache: CacheInfo;
  readonly warnings: readonly string[];
}

/** In-memory cache keyed by origin. */
export class DiscoveryCache {
  private readonly entries = new Map<string, CacheEntry>();
  get(origin: string): CacheEntry | undefined {
    return this.entries.get(origin);
  }
  set(origin: string, entry: CacheEntry): void {
    this.entries.set(origin, entry);
  }
  /** Mark an entry stale (tests use this instead of waiting a day). */
  expire(origin: string): void {
    const e = this.entries.get(origin);
    if (e) this.entries.set(origin, { ...e, cache: { ...e.cache, freshUntil: 0 } });
  }
  get size(): number {
    return this.entries.size;
  }
}

export interface DiscoveryOptions {
  readonly fetch?: typeof fetch;
  /** Allow http:// for loopback hosts only. For local test servers. */
  readonly allowInsecureLoopback?: boolean;
  /**
   * Check origin binding as if the file came from this https origin. Only
   * honoured together with allowInsecureLoopback and a loopback origin, so a
   * local test server can stand in for a provider's domain.
   */
  readonly assumeOrigin?: string;
  readonly cache?: DiscoveryCache;
  readonly now?: () => number;
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
}

function contentTypeOk(ct: string | null): { ok: boolean; why?: string } {
  if (!ct) return { ok: false, why: "no Content-Type" };
  const [type, ...params] = ct.split(";").map((s) => s.trim().toLowerCase());
  if (!(MEDIA_TYPES as readonly string[]).includes(type)) return { ok: false, why: `Content-Type '${type}' is not ${MEDIA_TYPES.join(" or ")}` };
  const charset = params.find((p) => p.startsWith("charset="));
  if (charset && charset.replace(/^charset="?|"?$/g, "") !== "utf-8") return { ok: false, why: `charset must be utf-8, got ${charset}` };
  return { ok: true };
}

/** Fetch, check and validate a provider's self-published description. */
export async function discover(input: string, opts: DiscoveryOptions = {}): Promise<DiscoveryResult> {
  const now = opts.now ?? Date.now;
  const doFetch = opts.fetch ?? fetch;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  let origin: ParsedOrigin;
  try {
    origin = parseOrigin(input, { allowInsecureLoopback: opts.allowInsecureLoopback });
  } catch (e) {
    return { ok: false, url: input, status: null, source: "none", errors: [(e as Error).message], warnings: [] };
  }
  const url = wellKnownUrl(origin);
  const fail = (status: number | null, ...errors: string[]): DiscoveryResult => ({ ok: false, url, status, source: "none", errors, warnings: [] });

  let bindingHost = origin.host;
  if (opts.assumeOrigin !== undefined) {
    if (!origin.loopback || !opts.allowInsecureLoopback) return fail(null, "assumeOrigin is only honoured for a loopback test server");
    try {
      bindingHost = parseOrigin(opts.assumeOrigin).host;
    } catch (e) {
      return fail(null, `assumeOrigin: ${(e as Error).message}`);
    }
  }

  const cached = opts.cache?.get(origin.origin);
  if (cached && cached.cache.freshUntil > now()) {
    return { ok: true, url, status: null, source: "cache", doc: cached.doc, errors: [], warnings: cached.warnings, cache: cached.cache };
  }

  const headers: Record<string, string> = { Accept: "application/stream-service+json, application/json;q=0.9" };
  if (cached?.cache.etag) headers["If-None-Match"] = cached.cache.etag;
  if (cached?.cache.lastModified) headers["If-Modified-Since"] = cached.cache.lastModified;

  let res: Response;
  try {
    res = await doFetch(url, {
      method: "GET",
      headers,
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10000),
    } as RequestInit);
  } catch (e) {
    return fail(null, `fetch failed: ${(e as Error).message}`);
  }

  if (res.status === 304 && cached) {
    await res.body?.cancel();
    const { cache, warnings } = cachePolicy(res.headers, now());
    const merged: CacheInfo = { ...cache, etag: cache.etag ?? cached.cache.etag, lastModified: cache.lastModified ?? cached.cache.lastModified };
    opts.cache?.set(origin.origin, { doc: cached.doc, cache: merged, warnings: [...cached.warnings] });
    return { ok: true, url, status: 304, source: "revalidated", doc: cached.doc, errors: [], warnings, cache: merged };
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
    return fail(res.status, `redirect (${res.status}) refused: a provider serves its description directly from its own origin`);
  }
  if (res.status === 404) {
    await res.body?.cancel();
    return fail(404, `no stream-service description at ${url}`);
  }
  if (res.status !== 200) {
    await res.body?.cancel();
    return fail(res.status, `HTTP ${res.status}`);
  }

  const errors: string[] = [];
  const warnings: string[] = [];
  const ct = contentTypeOk(res.headers.get("content-type"));
  if (!ct.ok) errors.push(`content-type: ${ct.why}`);
  const declared = Number(res.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel();
    return fail(200, `size: ${declared} bytes is over the ${maxBytes}-byte limit`);
  }
  let buf: Uint8Array;
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          return fail(200, `size: ${total} bytes is over the ${maxBytes}-byte limit`);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    buf = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      buf.set(c, offset);
      offset += c.byteLength;
    }
  } else {
    buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) return fail(200, `size: ${buf.byteLength} bytes is over the ${maxBytes}-byte limit`);
  }
  if (!res.headers.get("access-control-allow-origin")) {
    warnings.push("cors: no Access-Control-Allow-Origin; browser-based link generators can't read this file");
  }
  if (errors.length) return { ...fail(200, ...errors), warnings };

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return fail(200, "body is not valid UTF-8");
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return fail(200, `body is not JSON: ${(e as Error).message}`);
  }

  // Scan the raw text too: JSON.parse keeps only the last of duplicate keys,
  // and a secret in a dropped duplicate is still published.
  for (const f of scanString(text, "(raw body)")) {
    if (f.rule === "userinfo" || f.rule === "credential-param" || f.rule === "high-entropy" || f.rule === "jwt" || f.rule === "bearer" || f.rule === "private-key" || f.rule === "uuid") {
      errors.push(`${f.message} (in the raw body)`);
    }
  }
  const v = validateService(json, { mode: "reader" });
  for (const e of v.errors) errors.push(`${e.path || "/"}: ${e.message}`);
  for (const w of v.warnings) warnings.push(`${w.path || "/"}: ${w.message}`);
  const doc = json as ServiceDoc;
  if (v.ok && doc.published_by !== "provider") errors.push("a self-published description must say published_by: provider");
  if (errors.length) return { ok: false, url, status: 200, source: "network", errors: [...new Set(errors)], warnings };

  warnings.push(...originBindingWarnings(doc, bindingHost));
  const policy = cachePolicy(res.headers, now());
  warnings.push(...policy.warnings);
  opts.cache?.set(origin.origin, { doc, cache: policy.cache, warnings });
  return { ok: true, url, status: 200, source: "network", doc, errors: [], warnings, cache: policy.cache };
}

/** The text a provider publishes at /.well-known/stream-service. Throws on an invalid or non-provider document. */
export function renderWellKnown(doc: ServiceDoc): string {
  const v = validateService(doc);
  if (!v.ok) throw new DiscoveryError(`refusing to publish an invalid description: ${v.errors[0].path} ${v.errors[0].message}`);
  if (doc.published_by !== "provider") throw new DiscoveryError("only a provider publishes its own .well-known description");
  return JSON.stringify(doc, null, 2) + "\n";
}
