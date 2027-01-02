/**
 * forgeLinks(): a validated stream-service document plus the user's choices
 * and key, in memory, to app setup links and config snippets.
 *
 * Pure: no I/O, no clock, no globals. The key and passphrase live only in the
 * arguments and the returned strings; the caller's document is never modified
 * (the forge works on a frozen copy) and nothing derived from the key is cached.
 */
import { expand, templateVariables } from "./rfc6570.ts";
import { assertService } from "./validate.ts";
import { MOBLIN_CODECS, moblinLink, type MoblinDnsLookupStrategy, type MoblinSettings, type MoblinStream } from "./moblin.ts";
import type { Ingest, Region, ServiceDoc, Stats } from "./types.ts";

export type FormatId = "moblin" | "larix" | "srt" | "noalbs" | "irlwhatever" | "generic";
export const FORMATS: readonly FormatId[] = ["moblin", "larix", "srt", "noalbs", "irlwhatever", "generic"];

/**
 * How sure we are of each output's shape:
 * - source-checked: checked line by line against the app's source code
 * - spec: follows a published spec (Haivision SRT access control, RFC 6570)
 * - recalled-docs: from the maker's public docs, not verified against primary docs here
 * - assumed: the maker publishes no description; shape as documented by a third party
 */
export type Confidence = "source-checked" | "spec" | "recalled-docs" | "assumed";

export interface UserConfig {
  /** The stream key. Secret: kept in memory, never written to a service document. */
  readonly key?: string;
  /** An SRT passphrase, when the ingest needs one besides the key. Secret. */
  readonly passphrase?: string;
  /** Region id (hosted services). Defaults to the first region offering the ingest. */
  readonly region?: string;
  /** Server host name or IPv4 address (self-hosted services). */
  readonly host?: string;
  /** Ingest id or protocol. Defaults to the first ingest. */
  readonly ingest?: string;
  /** The {name} variable: a stream or path name, not a secret. */
  readonly name?: string;
  /** Label for the stream inside apps. */
  readonly label?: string;
  /** SRT latency or RIST buffer in ms; clamped to the ingest's range. */
  readonly latencyMs?: number;
  readonly moblin?: {
    readonly selected?: boolean;
    readonly adaptiveBitrate?: boolean;
    readonly dnsLookupStrategy?: MoblinDnsLookupStrategy;
  };
  /**
   * Whether the plain SRT URL carries a latency option: libsrt's srt-live-transmit
   * reads ms, FFmpeg (and so OBS) reads microseconds. Default: leave it out.
   */
  readonly srtUrlLatency?: "none" | "ms" | "us";
}

export type Forged =
  | {
      readonly ok: true;
      readonly format: FormatId;
      readonly value: string;
      readonly mediaType: "uri" | "json";
      readonly confidence: Confidence;
      readonly notes: readonly string[];
    }
  | { readonly ok: false; readonly format: FormatId; readonly reason: string };

export interface ForgeResult {
  readonly service: { readonly id: string; readonly name: string; readonly published_by: string };
  readonly region: Region | null;
  readonly host: string;
  readonly ingest: Ingest;
  readonly ingestIndex: number;
  /** The ingest URL template, expanded (holds the key when key_in is path or query). */
  readonly ingestUrl: string;
  /** The expanded SRT stream ID, for SRT and SRTLA. */
  readonly streamid?: string;
  /** The secret that goes in the SRT passphrase / RIST secret, if any. */
  readonly passphrase?: string;
  readonly bearer?: string;
  readonly latencyMs?: number;
  readonly label: string;
  readonly vars: Readonly<Record<string, string>>;
  readonly stats?: { readonly entry: Stats; readonly index: number; readonly url: string; readonly publisher?: string };
  readonly links: Readonly<Record<FormatId, Forged>>;
  readonly warnings: readonly string[];
}

export class ForgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ForgeError";
  }
}

/**
 * NOALBS stream server type for each stats shape, and the fields that type
 * takes besides statsUrl. From NOALBS's public README and stream_servers
 * source as recalled: verify against your NOALBS version.
 */
export const NOALBS_TYPES: Readonly<Record<string, { readonly type: string; readonly fields: readonly ("publisher" | "application" | "key")[] }>> = {
  "srt-live-server": { type: "SrtLiveServer", fields: ["publisher"] },
  belabox: { type: "Belabox", fields: ["publisher"] },
  openirl: { type: "OpenIRL", fields: [] },
  mediamtx: { type: "Mediamtx", fields: [] },
  nginx: { type: "Nginx", fields: ["application", "key"] },
  "node-media-server": { type: "NodeMediaServer", fields: ["application", "key"] },
  xiu: { type: "Xiu", fields: ["application", "key"] },
  rist: { type: "Rist", fields: [] },
};

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

function isValidHost(host: string): boolean {
  if (host.length === 0 || host.length > 253 || !HOST_RE.test(host)) return false;
  if (/^[0-9.]+$/.test(host)) {
    const parts = host.split(".");
    return parts.length === 4 && parts.every((p) => /^(?:0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
  }
  return true;
}

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const child of Object.values(v as object)) deepFreeze(child);
  }
  return v;
}

function pickIngest(doc: ServiceDoc, choice: string | undefined, region: string | undefined): [Ingest, number] {
  const offered = doc.ingest
    .map((ing, i) => [ing, i] as [Ingest, number])
    .filter(([ing]) => !region || !ing.regions || ing.regions.includes(region));
  if (offered.length === 0) throw new ForgeError(`no ingest is offered in region '${region}'`);
  if (!choice) return offered[0];
  const hit = offered.find(([ing]) => ing.id === choice) ?? offered.find(([ing]) => ing.protocol === choice);
  if (!hit) {
    const all = doc.ingest.find((ing) => ing.id === choice || ing.protocol === choice);
    throw new ForgeError(all ? `ingest '${choice}' is not offered in region '${region}'` : `no ingest '${choice}' in ${doc.id}`);
  }
  return hit;
}

function pickRegion(doc: ServiceDoc, cfg: UserConfig): Region | null {
  if (doc.deployment !== "hosted") return null;
  const regions = doc.regions ?? [];
  if (cfg.region) {
    const r = regions.find((x) => x.id === cfg.region);
    if (!r) throw new ForgeError(`no region '${cfg.region}' in ${doc.id} (has ${regions.map((x) => x.id).join(", ")})`);
    return r;
  }
  if (cfg.ingest) {
    const ing = doc.ingest.find((x) => x.id === cfg.ingest || x.protocol === cfg.ingest);
    if (ing?.regions) return regions.find((r) => ing.regions!.includes(r.id)) ?? regions[0];
  }
  return regions[0];
}

function defaultPort(scheme: string): number | undefined {
  return ({ rtmp: 1935, rtmps: 443, https: 443, http: 80 } as Record<string, number>)[scheme];
}

function hostPort(url: string): { scheme: string; host: string; port?: number } {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#:]+)(?::(\d+))?/i.exec(url);
  if (!m) return { scheme: "", host: "" };
  return { scheme: m[1].toLowerCase(), host: m[2], port: m[3] ? Number(m[3]) : defaultPort(m[1].toLowerCase()) };
}

/** srt:// or srtla:// URL with the stream ID (and passphrase) as query options. */
export function buildSrtUrl(base: string, streamid: string | undefined, opts: { passphrase?: string; pbkeylen?: number; latency?: number; latencyUnit?: "none" | "ms" | "us" } = {}): string {
  const params: string[] = [];
  if (streamid !== undefined) params.push(`streamid=${encodeURIComponent(streamid)}`);
  if (opts.passphrase) {
    params.push(`passphrase=${encodeURIComponent(opts.passphrase)}`);
    if (opts.pbkeylen) params.push(`pbkeylen=${opts.pbkeylen}`);
  }
  if (opts.latency !== undefined && opts.latencyUnit && opts.latencyUnit !== "none") {
    params.push(`latency=${opts.latencyUnit === "us" ? opts.latency * 1000 : opts.latency}`);
  }
  if (params.length === 0) return base;
  return base + (base.includes("?") ? "&" : "?") + params.join("&");
}

function clampLatency(range: { min?: number; max?: number; default: number } | undefined, wanted: number | undefined, warnings: string[]): number | undefined {
  if (!range) return wanted;
  const v = wanted ?? range.default;
  const lo = range.min ?? 0;
  const hi = range.max ?? Number.MAX_SAFE_INTEGER;
  const clamped = Math.min(hi, Math.max(lo, Math.round(v)));
  if (clamped !== v) warnings.push(`latency ${v} ms is outside ${lo}-${hi} ms; using ${clamped} ms`);
  return clamped;
}

const not = (format: FormatId, reason: string): Forged => ({ ok: false, format, reason });

/** Forge every link and snippet for one service, region, ingest and key. */
export function forgeLinks(serviceDoc: unknown, cfg: UserConfig): ForgeResult {
  // Work on a frozen copy: the caller's document is never touched, and nothing
  // below can write into the copy either.
  const doc = deepFreeze(structuredClone(assertService(serviceDoc)));
  const warnings: string[] = [];

  const region = pickRegion(doc, cfg);
  let host: string;
  if (region) {
    host = region.host;
    if (cfg.host && cfg.host !== region.host) warnings.push(`ignored host '${cfg.host}': hosted services use the region's host`);
  } else {
    if (!cfg.host) throw new ForgeError(`${doc.id} is self-hosted: give your server's host name or IPv4 address`);
    if (!isValidHost(cfg.host)) throw new ForgeError(`host '${cfg.host}' is not a host name or IPv4 address (no scheme, port or path)`);
    host = cfg.host;
  }
  const [ingest, ingestIndex] = pickIngest(doc, cfg.ingest, region?.id);

  const needsKey = doc.auth.key !== "none";
  const key = cfg.key ?? "";
  if (needsKey && key.length === 0) throw new ForgeError(`${doc.id} needs a stream key (${doc.auth.key})`);
  if (key.length > 256) throw new ForgeError("stream key is longer than 256 characters");
  if (/[\u0000-\u001f\u007f]/.test(key)) throw new ForgeError("stream key contains control characters");
  if (/[\u0000-\u001f\u007f]/.test(cfg.name ?? "")) throw new ForgeError("stream name contains control characters");
  for (const [what, v] of [["stream key", key], ["passphrase", cfg.passphrase ?? ""], ["stream name", cfg.name ?? ""]] as const) {
    if (LONE_SURROGATE.test(v)) throw new ForgeError(`${what} is not valid Unicode (lone surrogate)`);
  }
  if (needsKey && encodeURIComponent(key) !== key && ingest.key_in !== "passphrase" && ingest.key_in !== "bearer") {
    warnings.push("the key has characters RFC 6570 percent-encodes; the receiver sees the encoded form in the URL or stream ID");
  }

  const statsCandidate = (doc.stats ?? []).find((s) => NOALBS_TYPES[s.shape] && (!s.regions || !region || s.regions.includes(region.id)));
  const templates = [ingest.url, ingest.srt?.streamid ?? "", statsCandidate?.url ?? "", statsCandidate?.publisher ?? ""];
  const name = cfg.name ?? "";
  if (templates.some((t) => t !== "" && templateVariables(t).includes("name")) && name.length === 0) {
    throw new ForgeError("this ingest needs a stream name ({name})");
  }

  const vars: Record<string, string> = { host };
  if (needsKey) vars.key = key;
  if (name) vars.name = name;
  if (region) vars.region = region.id;

  const ingestUrl = expand(ingest.url, vars);
  const streamid = ingest.srt?.streamid !== undefined ? expand(ingest.srt.streamid, vars) : undefined;
  const isSrt = ingest.protocol === "srt" || ingest.protocol === "srtla";
  const latencyMs = isSrt ? clampLatency(ingest.srt?.latency_ms, cfg.latencyMs, warnings)
    : ingest.protocol === "rist" ? clampLatency(ingest.rist?.buffer_ms, cfg.latencyMs, warnings) : undefined;

  let passphrase: string | undefined;
  if (ingest.key_in === "passphrase") passphrase = key;
  else if (isSrt && ingest.srt?.passphrase === "required") {
    if (!cfg.passphrase) throw new ForgeError("this ingest needs an SRT passphrase as well as the key");
    passphrase = cfg.passphrase;
  } else if (isSrt && ingest.srt?.passphrase === "optional" && cfg.passphrase) passphrase = cfg.passphrase;
  if (isSrt && passphrase !== undefined && (passphrase.length < 10 || passphrase.length > 79)) {
    throw new ForgeError("an SRT passphrase must be 10 to 79 characters");
  }
  const bearer = ingest.key_in === "bearer" ? key : undefined;

  const where = region ? region.label : host;
  const label = cfg.label ?? `${doc.name} · ${where} · ${ingest.protocol.toUpperCase()}`;
  const { port } = hostPort(ingestUrl);

  // Stats: the first entry NOALBS knows, for this region.
  const statsIdx = (doc.stats ?? []).findIndex((s) => NOALBS_TYPES[s.shape] && (!s.regions || !region || s.regions.includes(region.id)));
  const statsEntry = statsIdx >= 0 ? doc.stats![statsIdx] : undefined;
  const stats = statsEntry
    ? {
        entry: statsEntry,
        index: statsIdx,
        url: expand(statsEntry.url, vars),
        publisher: statsEntry.publisher !== undefined ? expand(statsEntry.publisher, vars) : undefined,
      }
    : undefined;

  const srtUrl = isSrt
    ? buildSrtUrl(ingestUrl, streamid, { passphrase, pbkeylen: ingest.srt?.pbkeylen, latency: latencyMs, latencyUnit: cfg.srtUrlLatency ?? "none" })
    : undefined;
  const srtUrlNoLatency = isSrt ? buildSrtUrl(ingestUrl, streamid, { passphrase, pbkeylen: ingest.srt?.pbkeylen }) : undefined;
  const ristUrl = ingest.protocol === "rist" && passphrase !== undefined
    ? ingestUrl + (ingestUrl.includes("?") ? "&" : "?") + `secret=${encodeURIComponent(passphrase)}` +
      (ingest.rist?.encryption ? `&aes-type=${ingest.rist.encryption === "aes-256" ? 256 : 128}` : "")
    : ingestUrl;

  const links = {} as Record<FormatId, Forged>;

  // 1. Moblin
  if (ingest.key_in === "bearer") {
    links.moblin = not("moblin", "the key is a WHIP bearer token, and MoblinSettingsUrlStream has no field for one (ModelSettingsUrl.swift reads name, url, video, audio, srt, obs, twitch, kick)");
  } else {
    const preferred = (ingest.codecs ?? []).find((c) => c === "hevc" || c === "h264");
    const stream: MoblinStream = { name: label, url: isSrt ? srtUrlNoLatency! : ingest.protocol === "rist" ? ristUrl : ingestUrl };
    if (cfg.moblin?.selected !== false) stream.selected = true;
    if (preferred) stream.video = { codec: MOBLIN_CODECS[preferred] };
    if (isSrt) {
      stream.srt = {
        latency: latencyMs ?? 3000,
        adaptiveBitrateEnabled: cfg.moblin?.adaptiveBitrate ?? true,
        dnsLookupStrategy: cfg.moblin?.dnsLookupStrategy ?? "System",
      };
    }
    const settings: MoblinSettings = { streams: [stream] };
    const notes = ["Field shape and encoding checked against Moblin's Swift sources; see MOBLIN_COMPAT."];
    if (passphrase && isSrt) notes.push("The SRT passphrase rides in the URL query (?passphrase=), the srt:// URL convention; the Moblin stream JSON has no passphrase field.");
    if (ingest.protocol === "rist" && passphrase) notes.push("The RIST secret rides in the URL query (librist's secret= and aes-type= options); not checked against Moblin's RIST URL parser.");
    if (ingest.protocol === "whip") notes.push("WHIP URL passed as-is; Moblin's accepted WHIP URL schemes were not verified against a running app.");
    if (preferred) notes.push(`video.codec uses Moblin's SettingsStreamCodec raw value "${MOBLIN_CODECS[preferred]}" (upstream value, outside the checked deep-link files).`);
    links.moblin = { ok: true, format: "moblin", value: moblinLink(settings), mediaType: "uri", confidence: "source-checked", notes };
  }

  // 2. Larix Grove
  if (ingest.key_in === "bearer") {
    links.larix = not("larix", "the key is a WHIP bearer token; no Grove connection field for one is documented in the references");
  } else if (ingest.protocol === "rist" && passphrase !== undefined) {
    links.larix = not("larix", "no Grove connection field for a RIST secret is documented in the references");
  } else {
    const params: [string, string][] = [
      ["conn[][url]", ingestUrl],
      ["conn[][name]", label],
      ["conn[][overwrite]", "on"],
    ];
    const notes: string[] = ["Parameter names from Softvelum's public Larix Grove page; standards.json names only the larix://set/v1 prefix."];
    if (isSrt) {
      params.push(["conn[][srtmode]", "c"]);
      if (latencyMs !== undefined) params.push(["conn[][srtlatency]", String(latencyMs)]);
      if (streamid !== undefined) params.push(["conn[][srtstreamid]", streamid]);
      if (passphrase) {
        params.push(["conn[][srtpass]", passphrase]);
        if (ingest.srt?.pbkeylen) params.push(["conn[][srtpbkl]", String(ingest.srt.pbkeylen)]);
      }
    }
    if (ingest.protocol === "srtla") {
      notes.push("srtla:// in a Grove link: standards.json lists IRL Pro (which reads Grove links) as an SRTLA sender, but not Larix Broadcaster.");
    }
    if (ingest.protocol === "whip") notes.push("WHIP in Grove links is not covered by the references.");
    const value = "larix://set/v1?" + params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
    links.larix = { ok: true, format: "larix", value, mediaType: "uri", confidence: "recalled-docs", notes };
  }

  // 3. SRT / SRTLA URL with stream ID
  if (!isSrt) {
    links.srt = not("srt", `this ingest is ${ingest.protocol}, not SRT or SRTLA`);
  } else {
    const notes = [
      "Stream ID percent-encoded as one query value, so '#!::' survives (a bare '#' would start a fragment).",
    ];
    if (streamid?.startsWith("#!::")) notes.push("Stream ID in Haivision's access-control form (#!:: comma-separated key=value).");
    if ((cfg.srtUrlLatency ?? "none") === "none") notes.push(`No latency option in the URL (srt-live-transmit reads ms, FFmpeg/OBS read µs); set ${latencyMs} ms in the app.`);
    links.srt = { ok: true, format: "srt", value: srtUrl!, mediaType: "uri", confidence: "spec", notes };
  }

  // 4. NOALBS
  if (!stats) {
    const shapes = (doc.stats ?? []).map((s) => s.shape);
    links.noalbs = not("noalbs", shapes.length ? `no stats entry has a shape NOALBS parses (has: ${shapes.join(", ")})` : "the service lists no stats endpoint");
  } else {
    const t = NOALBS_TYPES[stats.entry.shape];
    const server: Record<string, string> = { type: t.type, statsUrl: stats.url };
    for (const f of t.fields) {
      if (f === "publisher" && stats.publisher !== undefined) server.publisher = stats.publisher;
      if (f === "application" && stats.entry.application) server.application = stats.entry.application;
      if (f === "key" && needsKey) server.key = key;
    }
    const ep = hostPort(ingestUrl);
    const stanza = {
      switcher: {
        streamServers: [
          {
            streamServer: server,
            name: `${doc.name} · ${where} · ${ingest.protocol}://${ep.host}${ep.port ? ":" + ep.port : ""}`,
            priority: 0,
            overrideScenes: null,
            dependsOn: null,
            enabled: true,
          },
        ],
      },
    };
    const notes = [
      `stats entry ${stats.index} (shape ${stats.entry.shape}) → NOALBS type ${t.type}; merge into config.json's switcher.streamServers.`,
      "NOALBS type and field names are from its public README as recalled; verify against your NOALBS version.",
    ];
    links.noalbs = { ok: true, format: "noalbs", value: JSON.stringify(stanza, null, 2), mediaType: "json", confidence: "recalled-docs", notes };
  }

  // 5. IRLwhatever
  if (ingest.key_in === "bearer" || ingest.protocol === "whip") {
    links.irlwhatever = not("irlwhatever", "the IRLwhatever link carries a name, a URL and an SRT latency; a WHIP setup doesn't fit");
  } else {
    const url = isSrt ? srtUrlNoLatency! : ingest.protocol === "rist" ? ristUrl : ingestUrl;
    const q = [`name=${encodeURIComponent(label)}`, `url=${encodeURIComponent(url)}`];
    if (isSrt && latencyMs !== undefined) q.push(`latency=${latencyMs}`);
    links.irlwhatever = {
      ok: true,
      format: "irlwhatever",
      value: "irlwhatever://import/?" + q.join("&"),
      mediaType: "uri",
      confidence: "assumed",
      notes: ["Undocumented by its maker: standards.json only says it carries a name, a URL and an SRT latency. Parameter names are this kit's assumption."],
    };
  }

  // 6. Generic payload
  const generic: Record<string, unknown> = {
    format: "stream-service-forged",
    v: 0,
    private: true,
    service: doc.id,
    region: region?.id ?? null,
    host,
    port: port ?? null,
    protocol: ingest.protocol,
    url: ingestUrl,
  };
  if (streamid !== undefined) generic.streamid = streamid;
  if (passphrase !== undefined) generic.passphrase = passphrase;
  if (bearer !== undefined) generic.bearer_token = bearer;
  if (latencyMs !== undefined) generic.latency_ms = latencyMs;
  if (stats) generic.stats = { shape: stats.entry.shape, url: stats.url };
  links.generic = {
    ok: true,
    format: "generic",
    value: JSON.stringify(generic, null, 2),
    mediaType: "json",
    confidence: "spec",
    notes: ["Plain fields for any app; private: it holds the key. Not a published format."],
  };

  return {
    service: { id: doc.id, name: doc.name, published_by: doc.published_by },
    region,
    host,
    ingest,
    ingestIndex,
    ingestUrl,
    streamid,
    passphrase,
    bearer,
    latencyMs,
    label,
    vars,
    stats,
    links,
    warnings,
  };
}
