/**
 * Independent parsers for every format the forge emits. Written from the
 * formats' descriptions, not from the forge: this file imports nothing from
 * forge.ts or moblin.ts, so a round trip (forge, then parse) checks the forge
 * against a second reading of each format rather than against itself.
 */

export class ParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParseError";
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Percent-decode as UTF-8; '+' stays '+' (this is RFC 3986, not form encoding). */
export function percentDecode(s: string): string {
  if (/%(?![0-9A-Fa-f]{2})/.test(s)) throw new ParseError("stray '%' not followed by two hex digits");
  const bytes: number[] = [];
  let out = "";
  const flush = () => {
    if (bytes.length === 0) return;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
    out += text;
    bytes.length = 0;
  };
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === "%") {
      bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      flush();
      out += s[i];
    }
  }
  try {
    flush();
  } catch {
    throw new ParseError("percent-encoded bytes are not valid UTF-8");
  }
  return out;
}

/** Split a query string into decoded [name, value] pairs, keeping order and repeats. */
export function parseQuery(query: string): [string, string][] {
  if (query === "") return [];
  return query.split("&").map((part) => {
    const eq = part.indexOf("=");
    const name = eq < 0 ? part : part.slice(0, eq);
    const value = eq < 0 ? "" : part.slice(eq + 1);
    return [percentDecode(name), percentDecode(value)];
  });
}

// ------------------------------------------------------------------ stream URLs

export interface ParsedStreamUrl {
  readonly scheme: string;
  readonly host: string;
  readonly port: number | null;
  /** Decoded path, "" when absent. */
  readonly path: string;
  readonly query: readonly [string, string][];
  /** The decoded streamid query option, if present. */
  readonly streamid?: string;
  /** Haivision access-control fields when the stream ID starts with "#!::". */
  readonly accessControl?: Readonly<Record<string, string>>;
  readonly passphrase?: string;
  readonly latency?: number;
  /** The URL without its streamid, passphrase and latency options. */
  readonly base: string;
}

const DEFAULT_PORTS: Record<string, number> = { rtmp: 1935, rtmps: 443, https: 443, http: 80, rtsp: 554 };
const SRT_OPTIONS = new Set(["streamid", "passphrase", "latency", "pbkeylen"]);

/**
 * Parse a Haivision access-control stream ID: "#!::" then comma-separated
 * key=value pairs. The syntax has no escaping, so values can't hold ','.
 */
export function parseAccessControl(streamid: string): Record<string, string> {
  if (!streamid.startsWith("#!::")) throw new ParseError("not an access-control stream ID (no #!:: prefix)");
  const out: Record<string, string> = {};
  const body = streamid.slice(4);
  if (body === "") return out;
  for (const pair of body.split(",")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) throw new ParseError(`access-control field '${pair}' has no key=value`);
    const k = pair.slice(0, eq);
    if (Object.prototype.hasOwnProperty.call(out, k)) throw new ParseError(`access-control key '${k}' repeats`);
    const v = pair.slice(eq + 1);
    if (k === "__proto__") Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
    else out[k] = v;
  }
  return out;
}

/** Parse srt://, srtla://, rtmp(s)://, rist://, http(s)://, rtsp:// stream URLs. */
export function parseStreamUrl(url: string): ParsedStreamUrl {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(#.*)?$/.exec(url);
  if (!m) throw new ParseError(`not a URL: ${url.slice(0, 40)}`);
  const [, rawScheme, authority, rawPath, rawQuery = "", fragment] = m;
  if (fragment !== undefined) throw new ParseError("URL has a fragment; an unencoded '#' in a stream ID would end up here");
  if (authority.includes("@")) throw new ParseError("URL has user info");
  const scheme = rawScheme.toLowerCase();
  const hp = /^(\[[0-9A-Fa-f:.]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(authority);
  if (!hp) throw new ParseError(`bad authority '${authority}'`);
  const port = hp[2] !== undefined ? Number(hp[2]) : DEFAULT_PORTS[scheme] ?? null;
  if (port !== null && (port < 1 || port > 65535)) throw new ParseError(`port ${port} out of range`);
  const query = parseQuery(rawQuery);
  const isSrt = scheme === "srt" || scheme === "srtla";
  const get = (k: string) => query.find(([n]) => n === k)?.[1];
  const streamid = isSrt ? get("streamid") : undefined;
  const latencyRaw = isSrt ? get("latency") : undefined;
  const kept = isSrt ? rawQuery.split("&").filter((p) => p !== "" && !SRT_OPTIONS.has(percentDecode(p.split("=")[0]))) : rawQuery ? [rawQuery] : [];
  return {
    scheme,
    host: hp[1].toLowerCase(),
    port,
    path: percentDecode(rawPath),
    query,
    streamid,
    accessControl: streamid?.startsWith("#!::") ? parseAccessControl(streamid) : undefined,
    passphrase: isSrt ? get("passphrase") : undefined,
    latency: latencyRaw !== undefined ? Number(latencyRaw) : undefined,
    base: `${rawScheme}://${authority}${rawPath}${kept.length ? "?" + kept.join("&") : ""}`,
  };
}

// ------------------------------------------------------------------ moblin://

export interface ParsedMoblinStream {
  readonly name: string;
  readonly url: string;
  readonly selected: boolean;
  readonly codec?: string;
  readonly srt?: { readonly latency?: number; readonly adaptiveBitrateEnabled?: boolean; readonly dnsLookupStrategy?: string };
  readonly endpoint: ParsedStreamUrl;
}

export interface ParsedMoblin {
  readonly json: unknown;
  readonly streams: readonly ParsedMoblinStream[];
  /** Keys Moblin's decoder would ignore. */
  readonly ignored: readonly string[];
}

const MOBLIN_KEYS: Record<string, readonly string[]> = {
  "": ["streams", "quickButtons", "webBrowser", "remoteControl", "moblinCloud"],
  stream: ["name", "url", "selected", "backgroundStreaming", "backgroundStreamingPiP", "video", "audio", "srt", "obs", "twitch", "kick"],
  video: ["resolution", "fps", "bitrate", "codec", "bFrames", "maxKeyFrameInterval"],
  srt: ["latency", "adaptiveBitrateEnabled", "dnsLookupStrategy"],
};
const MOBLIN_DNS = ["System", "IPv4", "IPv6", "IPv4 and IPv6"];
const MOBLIN_CODEC_VALUES = ["H.265/HEVC", "H.264/AVC"];
const INT32_MAX = 2147483647;

/**
 * Read a moblin:// link the way Moblin does: the path must be empty, the
 * query is percent-decoded once and must be JSON in MoblinSettingsUrl's shape
 * (stream name and url are required strings; the rest is optional and typed).
 */
export function parseMoblinLink(link: string): ParsedMoblin {
  const m = /^moblin:\/\/([^/?#]*)([^?#]*)\?([^#]*)(#.*)?$/.exec(link);
  if (!m) throw new ParseError("not a moblin:// link with a query");
  if (m[1] !== "" || m[2] !== "") throw new ParseError("Custom URL path is not empty");
  if (m[4] !== undefined) throw new ParseError("link has a fragment (an unencoded '#'); Moblin would drop it from the query");
  let json: unknown;
  try {
    json = JSON.parse(percentDecode(m[3]));
  } catch (e) {
    throw new ParseError(`query is not JSON: ${(e as Error).message}`);
  }
  if (!isObj(json)) throw new ParseError("settings must be a JSON object");
  const ignored: string[] = [];
  const known = (obj: Record<string, unknown>, kind: string, at: string) => {
    for (const k of Object.keys(obj)) if (!MOBLIN_KEYS[kind].includes(k)) ignored.push(`${at}${k}`);
  };
  known(json, "", "");
  const streams: ParsedMoblinStream[] = [];
  const rawStreams = json.streams;
  if (rawStreams !== undefined && !Array.isArray(rawStreams)) throw new ParseError("streams must be an array");
  (rawStreams ?? []).forEach((s: unknown, i: number) => {
    if (!isObj(s)) throw new ParseError(`streams[${i}] must be an object`);
    if (typeof s.name !== "string" || typeof s.url !== "string") throw new ParseError(`streams[${i}] needs string name and url`);
    known(s, "stream", `streams[${i}].`);
    if (s.selected !== undefined && typeof s.selected !== "boolean") throw new ParseError(`streams[${i}].selected must be a boolean`);
    let codec: string | undefined;
    if (s.video !== undefined) {
      if (!isObj(s.video)) throw new ParseError(`streams[${i}].video must be an object`);
      known(s.video, "video", `streams[${i}].video.`);
      if (s.video.codec !== undefined) {
        if (typeof s.video.codec !== "string" || !MOBLIN_CODEC_VALUES.includes(s.video.codec)) {
          throw new ParseError(`streams[${i}].video.codec ${JSON.stringify(s.video.codec)} is not a Moblin codec`);
        }
        codec = s.video.codec;
      }
    }
    let srt: ParsedMoblinStream["srt"];
    if (s.srt !== undefined) {
      if (!isObj(s.srt)) throw new ParseError(`streams[${i}].srt must be an object`);
      known(s.srt, "srt", `streams[${i}].srt.`);
      const { latency, adaptiveBitrateEnabled, dnsLookupStrategy } = s.srt;
      if (latency !== undefined && (!Number.isInteger(latency) || (latency as number) < 0 || (latency as number) > INT32_MAX)) {
        throw new ParseError(`streams[${i}].srt.latency must be a non-negative Int32`);
      }
      if (adaptiveBitrateEnabled !== undefined && typeof adaptiveBitrateEnabled !== "boolean") {
        throw new ParseError(`streams[${i}].srt.adaptiveBitrateEnabled must be a boolean`);
      }
      if (dnsLookupStrategy !== undefined && !MOBLIN_DNS.includes(dnsLookupStrategy as string)) {
        throw new ParseError(`streams[${i}].srt.dnsLookupStrategy ${JSON.stringify(dnsLookupStrategy)} is not a Moblin value`);
      }
      srt = {
        latency: latency as number | undefined,
        adaptiveBitrateEnabled: adaptiveBitrateEnabled as boolean | undefined,
        dnsLookupStrategy: dnsLookupStrategy as string | undefined,
      };
    }
    streams.push({ name: s.name, url: s.url.trim(), selected: s.selected === true, codec, srt, endpoint: parseStreamUrl(s.url.trim()) });
  });
  return { json, streams, ignored };
}

// ------------------------------------------------------------------ larix://set/v1

export interface LarixConnection {
  readonly [field: string]: string;
}

export interface ParsedLarix {
  readonly connections: readonly LarixConnection[];
  /** Non-connection parameters (enc[...] and others), decoded. */
  readonly other: readonly [string, string][];
}

/**
 * Read a Larix Grove link: larix://set/v1?conn[][field]=value&... A field that
 * repeats starts the next connection, as PHP-style "[]" arrays do.
 */
export function parseLarixLink(link: string): ParsedLarix {
  const m = /^larix:\/\/set\/v1\?([^#]*)$/.exec(link);
  if (!m) throw new ParseError("not a larix://set/v1 link");
  const connections: Record<string, string>[] = [];
  const other: [string, string][] = [];
  let current: Record<string, string> | null = null;
  for (const [name, value] of parseQuery(m[1])) {
    const c = /^conn\[\]\[([A-Za-z0-9_]+)\]$/.exec(name);
    if (!c) {
      other.push([name, value]);
      continue;
    }
    if (!current || Object.prototype.hasOwnProperty.call(current, c[1])) {
      current = {};
      connections.push(current);
    }
    if (c[1] === "__proto__") Object.defineProperty(current, c[1], { value, enumerable: true, writable: true, configurable: true });
    else current[c[1]] = value;
  }
  for (const [i, conn] of connections.entries()) {
    if (!conn.url) throw new ParseError(`connection ${i} has no url`);
  }
  return { connections, other };
}

// ------------------------------------------------------------------ NOALBS

export interface ParsedNoalbsServer {
  readonly type: string;
  /** The stream-service stats shape for this NOALBS type, if it maps to one. */
  readonly shape?: string;
  readonly statsUrl: string;
  readonly stats: ParsedStreamUrl;
  readonly publisher?: string;
  readonly application?: string;
  readonly key?: string;
  readonly name?: string;
  readonly enabled?: boolean;
  readonly priority?: number;
}

const NOALBS_SHAPES: Record<string, string> = {
  SrtLiveServer: "srt-live-server",
  Belabox: "belabox",
  OpenIRL: "openirl",
  Mediamtx: "mediamtx",
  Nginx: "nginx",
  NodeMediaServer: "node-media-server",
  Xiu: "xiu",
  Rist: "rist",
};

/**
 * Read a NOALBS config fragment: a whole config with switcher.streamServers, a
 * streamServers array, or one entry. Each entry needs streamServer.type and a
 * statsUrl.
 */
export function parseNoalbsStanza(text: string): ParsedNoalbsServer[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new ParseError(`not JSON: ${(e as Error).message}`);
  }
  let entries: unknown[];
  if (Array.isArray(json)) entries = json;
  else if (isObj(json) && isObj(json.switcher) && Array.isArray(json.switcher.streamServers)) entries = json.switcher.streamServers;
  else if (isObj(json) && "streamServer" in json) entries = [json];
  else throw new ParseError("no switcher.streamServers, array or streamServer entry");
  return entries.map((e, i) => {
    if (!isObj(e) || !isObj(e.streamServer)) throw new ParseError(`entry ${i} has no streamServer object`);
    const s = e.streamServer;
    if (typeof s.type !== "string") throw new ParseError(`entry ${i} has no type`);
    if (typeof s.statsUrl !== "string") throw new ParseError(`entry ${i} has no statsUrl`);
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    return {
      type: s.type,
      shape: NOALBS_SHAPES[s.type],
      statsUrl: s.statsUrl,
      stats: parseStreamUrl(s.statsUrl),
      publisher: str(s.publisher),
      application: str(s.application),
      key: str(s.key),
      name: str(e.name),
      enabled: typeof e.enabled === "boolean" ? e.enabled : undefined,
      priority: typeof e.priority === "number" ? e.priority : undefined,
    };
  });
}

// ------------------------------------------------------------------ irlwhatever://import/

export interface ParsedIrlwhatever {
  readonly name?: string;
  readonly url: string;
  readonly latency?: number;
  readonly endpoint: ParsedStreamUrl;
}

export function parseIrlwhateverLink(link: string): ParsedIrlwhatever {
  const m = /^irlwhatever:\/\/import\/\?([^#]*)$/.exec(link);
  if (!m) throw new ParseError("not an irlwhatever://import/ link");
  const q = parseQuery(m[1]);
  const get = (k: string) => q.find(([n]) => n === k)?.[1];
  const url = get("url");
  if (!url) throw new ParseError("no url parameter");
  const latency = get("latency");
  if (latency !== undefined && !/^\d+$/.test(latency)) throw new ParseError("latency is not a whole number of ms");
  return { name: get("name"), url, latency: latency !== undefined ? Number(latency) : undefined, endpoint: parseStreamUrl(url) };
}

// ------------------------------------------------------------------ generic payload

export interface ParsedGeneric {
  readonly service: string;
  readonly region: string | null;
  readonly host: string;
  readonly port: number | null;
  readonly protocol: string;
  readonly url: string;
  readonly streamid?: string;
  readonly passphrase?: string;
  readonly bearer_token?: string;
  readonly latency_ms?: number;
  readonly endpoint: ParsedStreamUrl;
}

export function parseGenericPayload(text: string): ParsedGeneric {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new ParseError(`not JSON: ${(e as Error).message}`);
  }
  if (!isObj(json) || json.format !== "stream-service-forged" || json.v !== 0) throw new ParseError("not a stream-service-forged v0 payload");
  for (const k of ["service", "host", "protocol", "url"]) if (typeof json[k] !== "string") throw new ParseError(`${k} must be a string`);
  return { ...(json as unknown as ParsedGeneric), endpoint: parseStreamUrl(json.url as string) };
}

// ------------------------------------------------------------------ any

export type ParsedAny =
  | { readonly format: "moblin"; readonly parsed: ParsedMoblin }
  | { readonly format: "larix"; readonly parsed: ParsedLarix }
  | { readonly format: "srt"; readonly parsed: ParsedStreamUrl }
  | { readonly format: "noalbs"; readonly parsed: ParsedNoalbsServer[] }
  | { readonly format: "irlwhatever"; readonly parsed: ParsedIrlwhatever }
  | { readonly format: "generic"; readonly parsed: ParsedGeneric };

/** Detect the format from its prefix and parse it. */
export function parseAny(text: string): ParsedAny {
  const t = text.trim();
  if (t.startsWith("moblin://")) return { format: "moblin", parsed: parseMoblinLink(t) };
  if (t.startsWith("larix://")) return { format: "larix", parsed: parseLarixLink(t) };
  if (/^srt(?:la)?:\/\//i.test(t)) return { format: "srt", parsed: parseStreamUrl(t) };
  if (t.startsWith("irlwhatever://")) return { format: "irlwhatever", parsed: parseIrlwhateverLink(t) };
  if (t.startsWith("{") || t.startsWith("[")) {
    const json = JSON.parse(t);
    if (isObj(json) && json.format === "stream-service-forged") return { format: "generic", parsed: parseGenericPayload(t) };
    return { format: "noalbs", parsed: parseNoalbsStanza(t) };
  }
  throw new ParseError("unrecognised link or snippet");
}
