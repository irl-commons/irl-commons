/**
 * Round trip: parse every forged output with the independent parsers and
 * compare what comes back with what went in (the document, the user's
 * choices and key), field by field. Expected values are computed here from
 * the inputs, not copied from the forge's own result.
 */
import { matchTemplate, TemplateError } from "./rfc6570.ts";
import type { ForgeResult, FormatId, UserConfig } from "./forge.ts";
import {
  parseGenericPayload,
  parseIrlwhateverLink,
  parseLarixLink,
  parseMoblinLink,
  parseNoalbsStanza,
  parseStreamUrl,
  type ParsedStreamUrl,
} from "./parsers.ts";
import type { Ingest, ServiceDoc } from "./types.ts";

export interface RoundTripRow {
  readonly format: FormatId;
  readonly field: string;
  readonly expected: string;
  readonly actual: string;
  readonly ok: boolean;
  /** True when the value is a secret: UIs mask it. */
  readonly secret?: boolean;
}

export interface RoundTripReport {
  readonly rows: readonly RoundTripRow[];
  readonly skipped: readonly { readonly format: FormatId; readonly reason: string }[];
  readonly ok: boolean;
}

const SCHEMES: Record<string, string> = { srt: "srt", srtla: "srtla", rtmp: "rtmp", rtmps: "rtmps", rist: "rist" };
const DEFAULT_PORTS: Record<string, number> = { rtmp: 1935, rtmps: 443, https: 443, http: 80 };

function expectedScheme(ing: Ingest): string {
  return SCHEMES[ing.protocol] ?? (ing.url.startsWith("http://") ? "http" : "https");
}

function expectedPort(ing: Ingest): number | null {
  const m = /\{host\}:(\d+)/.exec(ing.url);
  if (m) return Number(m[1]);
  return DEFAULT_PORTS[expectedScheme(ing)] ?? null;
}

function expectedLatency(ing: Ingest, cfg: UserConfig): number | undefined {
  const range = ing.protocol === "srt" || ing.protocol === "srtla" ? ing.srt?.latency_ms : ing.protocol === "rist" ? ing.rist?.buffer_ms : undefined;
  if (!range) return undefined;
  const v = Math.round(cfg.latencyMs ?? range.default);
  return Math.min(range.max ?? Infinity, Math.max(range.min ?? 0, v));
}

function tryMatch(template: string | undefined, value: string | undefined): Record<string, string> | null {
  if (template === undefined || value === undefined) return null;
  try {
    return matchTemplate(template, value);
  } catch (e) {
    if (e instanceof TemplateError) return null;
    throw e;
  }
}

/** Recover the key from a parsed endpoint, following the document's key_in. */
function recoverKey(ing: Ingest, ep: ParsedStreamUrl | undefined, extra: { streamid?: string; passphrase?: string; bearer?: string; rawUrl?: string }): string | undefined {
  switch (ing.key_in) {
    case "streamid":
      return tryMatch(ing.srt?.streamid, extra.streamid ?? ep?.streamid)?.key;
    case "path":
    case "query": {
      const url = extra.rawUrl ?? ep?.base;
      const m = tryMatch(ing.url, url);
      if (m?.key !== undefined) return m.key;
      return ep?.query.find(([n]) => n === "key")?.[1];
    }
    case "passphrase":
      return extra.passphrase ?? ep?.passphrase ?? ep?.query.find(([n]) => n === "secret")?.[1];
    case "bearer":
      return extra.bearer;
    default:
      return undefined;
  }
}

export function roundTrip(doc: ServiceDoc, cfg: UserConfig, result: ForgeResult): RoundTripReport {
  const rows: RoundTripRow[] = [];
  const skipped: { format: FormatId; reason: string }[] = [];
  const ing = doc.ingest[result.ingestIndex];
  const host = (result.region ? doc.regions!.find((r) => r.id === result.region!.id)!.host : cfg.host!).toLowerCase();
  const port = expectedPort(ing);
  const scheme = expectedScheme(ing);
  const needsKey = doc.auth.key !== "none";
  const key = needsKey ? cfg.key ?? "" : undefined;
  const isSrt = ing.protocol === "srt" || ing.protocol === "srtla";
  const latency = expectedLatency(ing, cfg);
  const passphrase =
    ing.key_in === "passphrase" ? cfg.key : isSrt && ing.srt?.passphrase !== "none" && ing.srt?.passphrase !== undefined ? cfg.passphrase : undefined;

  const row = (format: FormatId, field: string, expected: unknown, actual: unknown, secret = false) => {
    const e = expected === undefined ? "(none)" : String(expected);
    const a = actual === undefined ? "(none)" : String(actual);
    rows.push({ format, field, expected: e, actual: a, ok: e === a, secret });
  };
  const endpoint = (format: FormatId, ep: ParsedStreamUrl) => {
    row(format, "protocol", scheme, ep.scheme);
    row(format, "host", host, ep.host);
    row(format, "port", port, ep.port ?? undefined);
  };

  for (const [format, forged] of Object.entries(result.links) as [FormatId, ForgeResult["links"][FormatId]][]) {
    if (!forged.ok) {
      skipped.push({ format, reason: forged.reason });
      continue;
    }
    try {
      switch (format) {
        case "moblin": {
          const p = parseMoblinLink(forged.value);
          row(format, "streams", 1, p.streams.length);
          const s = p.streams[0];
          endpoint(format, s.endpoint);
          if (needsKey) row(format, "key", key, recoverKey(ing, s.endpoint, { rawUrl: s.url }), true);
          if (isSrt) {
            row(format, "streamid template", "match", tryMatch(ing.srt?.streamid, s.endpoint.streamid) ? "match" : "no match");
            row(format, "srt.latency", latency, s.srt?.latency);
            row(format, "passphrase", passphrase, s.endpoint.passphrase, true);
          }
          row(format, "name", result.label, s.name);
          row(format, "selected", cfg.moblin?.selected !== false, s.selected);
          const pref = (ing.codecs ?? []).find((c) => c === "hevc" || c === "h264");
          row(format, "video.codec", pref === "hevc" ? "H.265/HEVC" : pref === "h264" ? "H.264/AVC" : undefined, s.codec);
          row(format, "keys Moblin ignores", "", p.ignored.join(", "));
          break;
        }
        case "larix": {
          const p = parseLarixLink(forged.value);
          row(format, "connections", 1, p.connections.length);
          const c = p.connections[0];
          const ep = parseStreamUrl(c.url);
          endpoint(format, ep);
          row(format, "name", result.label, c.name);
          row(format, "overwrite", "on", c.overwrite);
          if (isSrt) {
            row(format, "srtmode", "c", c.srtmode);
            row(format, "srtlatency", latency, c.srtlatency);
            row(format, "passphrase", passphrase, c.srtpass, true);
          }
          if (needsKey) row(format, "key", key, recoverKey(ing, ep, { streamid: c.srtstreamid, rawUrl: c.url }), true);
          break;
        }
        case "srt": {
          const ep = parseStreamUrl(forged.value);
          endpoint(format, ep);
          row(format, "streamid template", "match", tryMatch(ing.srt?.streamid, ep.streamid) ? "match" : "no match");
          if (needsKey) row(format, "key", key, recoverKey(ing, ep, {}), true);
          row(format, "passphrase", passphrase, ep.passphrase, true);
          if (ing.srt?.streamid?.startsWith("#!::")) {
            row(format, "access-control m", /,m=([a-z]+)/.exec(ing.srt.streamid)?.[1], ep.accessControl?.m);
          }
          break;
        }
        case "noalbs": {
          const [s] = parseNoalbsStanza(forged.value);
          const entry = result.stats!.entry;
          row(format, "stats shape", entry.shape, s.shape);
          const statsTemplate = entry.url;
          const vars = tryMatch(statsTemplate, s.statsUrl);
          row(format, "stats URL template", "match", vars ? "match" : "no match");
          if (statsTemplate.includes("{host}")) row(format, "stats host", host, vars?.host);
          if (entry.application) row(format, "application", entry.application, s.application);
          if (needsKey) {
            const fromUrl = vars?.key;
            const fromPublisher = tryMatch(entry.publisher, s.publisher)?.key;
            const recovered = s.key ?? fromPublisher ?? fromUrl;
            if (statsTemplate.includes("{key}") || entry.publisher?.includes("{key}") || s.key !== undefined) {
              row(format, "key", key, recovered, true);
            }
          }
          row(format, "enabled", true, s.enabled);
          break;
        }
        case "irlwhatever": {
          const p = parseIrlwhateverLink(forged.value);
          endpoint(format, p.endpoint);
          if (needsKey) row(format, "key", key, recoverKey(ing, p.endpoint, { rawUrl: p.url }), true);
          row(format, "name", result.label, p.name);
          if (isSrt) row(format, "latency", latency, p.latency);
          break;
        }
        case "generic": {
          const p = parseGenericPayload(forged.value);
          endpoint(format, p.endpoint);
          row(format, "service", doc.id, p.service);
          row(format, "region", result.region?.id ?? null, p.region);
          if (needsKey) {
            row(format, "key", key, recoverKey(ing, p.endpoint, { streamid: p.streamid, passphrase: p.passphrase, bearer: p.bearer_token, rawUrl: p.url }), true);
          }
          row(format, "passphrase", passphrase, p.passphrase, true);
          row(format, "latency_ms", latency, p.latency_ms);
          break;
        }
      }
    } catch (e) {
      rows.push({ format, field: "parse", expected: "parses", actual: (e as Error).message, ok: false });
    }
  }
  return { rows, skipped, ok: rows.every((r) => r.ok) };
}
