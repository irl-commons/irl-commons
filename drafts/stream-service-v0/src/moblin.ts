/**
 * Moblin settings link (moblin://?<json>): the Codable shape Moblin decodes,
 * the creator's percent-encoding, and a field-by-field compatibility map to
 * the Moblin Swift sources it was checked against.
 *
 * Read side (what Moblin accepts), ModelSettingsUrl.swift:
 *   handleSettingsUrlWithConfirmation: path must be empty (l.248), the query
 *   is read with url.query(percentEncoded: false) (l.251) and decoded with
 *   MoblinSettingsUrl.fromString (l.256).
 *   handleSettingsUrlsDefaultStreams: which stream fields are applied, and
 *   their range checks (l.33-90).
 * Write side (what Moblin's own creator emits), DeepLinkCreatorSettingsView.swift:
 *   updateDeepLink: JSON, percent-encoded with CharacterSet.urlQueryAllowed,
 *   then %7B %7D %5B %5D %22 turned back into { } [ ] " (l.104-112).
 */

/** Values of SettingsDnsLookupStrategy (Settings.swift l.475-480). */
export const MOBLIN_DNS_STRATEGIES = ["System", "IPv4", "IPv6", "IPv4 and IPv6"] as const;
export type MoblinDnsLookupStrategy = (typeof MOBLIN_DNS_STRATEGIES)[number];

/**
 * Raw values of SettingsStreamCodec (defined in Moblin's SettingsStream source,
 * outside the five deep-link Swift files checked by line anchor below).
 */
export const MOBLIN_CODECS = { hevc: "H.265/HEVC", h264: "H.264/AVC" } as const;
export type MoblinCodec = (typeof MOBLIN_CODECS)[keyof typeof MOBLIN_CODECS];

/** Moblin's own default SRT latency (Settings.swift l.10). */
export const MOBLIN_DEFAULT_SRT_LATENCY = 3000;

/** The subset of MoblinSettingsUrlStream this kit writes. */
export interface MoblinStream {
  name: string;
  url: string;
  selected?: boolean;
  video?: { codec?: MoblinCodec };
  srt?: { latency?: number; adaptiveBitrateEnabled?: boolean; dnsLookupStrategy?: MoblinDnsLookupStrategy };
}

export interface MoblinSettings {
  streams?: MoblinStream[];
}

/**
 * Every key Moblin's import reads (ModelSettingsUrl.swift), by object. Used by
 * the parser to report keys Moblin would ignore, and by tests to prove the
 * forge writes nothing outside this shape.
 */
export const MOBLIN_KNOWN_KEYS = {
  settings: ["streams", "quickButtons", "webBrowser", "remoteControl", "moblinCloud"],
  stream: ["name", "url", "selected", "backgroundStreaming", "backgroundStreamingPiP", "video", "audio", "srt", "obs", "twitch", "kick"],
  video: ["resolution", "fps", "bitrate", "codec", "bFrames", "maxKeyFrameInterval"],
  audio: ["bitrate"],
  srt: ["latency", "adaptiveBitrateEnabled", "dnsLookupStrategy"],
  obs: ["webSocketUrl", "webSocketPassword"],
  twitch: ["channelName", "channelId"],
  kick: ["channelName"],
} as const;

export interface CompatEntry {
  /** JSON path in the settings object. */
  readonly field: string;
  /** What the forge puts there. */
  readonly written: string;
  /** Where Moblin reads it, and what it checks. */
  readonly swift: string;
  /** "source": checked against the cited Swift source files. "upstream": a value from another Moblin source file. */
  readonly evidence: "source" | "upstream";
}

export const MOBLIN_COMPAT: readonly CompatEntry[] = [
  {
    field: "(link)",
    written: "moblin://?<query>, empty path, no fragment",
    swift: "ModelSettingsUrl.swift l.248 guard url.path.isEmpty; l.251 url.query(percentEncoded: false)",
    evidence: "source",
  },
  {
    field: "(encoding)",
    written: "JSON percent-encoded outside RFC 3986 query characters, then { } [ ] \" restored",
    swift: "DeepLinkCreatorSettingsView.swift l.104-112 addingPercentEncoding(.urlQueryAllowed) + 5 replace() calls",
    evidence: "source",
  },
  {
    field: "streams[]",
    written: "one stream",
    swift: "ModelSettingsUrl.swift l.19 for stream in settings.streams ?? []",
    evidence: "source",
  },
  {
    field: "streams[].name",
    written: "stream label (service, region, protocol)",
    swift: "ModelSettingsUrl.swift l.22-29 name collision check, makeUniqueName",
    evidence: "source",
  },
  {
    field: "streams[].url",
    written: "expanded ingest URL; for SRT(LA) with ?streamid= (and ?passphrase= when needed)",
    swift: "ModelSettingsUrl.swift l.33 targetStream.url = stream.url.trim()",
    evidence: "source",
  },
  {
    field: "streams[].selected",
    written: "true, or omitted (the creator only writes it when true)",
    swift: "ModelSettingsUrl.swift l.34 if stream.selected == true; DeepLinkCreatorSettingsView.swift l.11-13",
    evidence: "source",
  },
  {
    field: "streams[].video.codec",
    written: "\"H.265/HEVC\" or \"H.264/AVC\", from the ingest's preferred codec",
    swift: "ModelSettingsUrl.swift l.53 if let codec = video.codec (SettingsStreamCodec raw value)",
    evidence: "upstream",
  },
  {
    field: "streams[].srt.latency",
    written: "the chosen latency in ms (Int32 >= 0), SRT and SRTLA only",
    swift: "ModelSettingsUrl.swift l.69-70; DeepLinkCreatorStreamSettingsView.swift l.110 submitLatency requires >= 0",
    evidence: "source",
  },
  {
    field: "streams[].srt.adaptiveBitrateEnabled",
    written: "true (the creator's default)",
    swift: "ModelSettingsUrl.swift l.72-73; SettingsDeepLinkCreator.swift l.71 default true",
    evidence: "source",
  },
  {
    field: "streams[].srt.dnsLookupStrategy",
    written: "\"System\" unless chosen",
    swift: "ModelSettingsUrl.swift l.75-76; Settings.swift l.475-480 SettingsDnsLookupStrategy raw values",
    evidence: "source",
  },
];

/**
 * Source anchors behind MOBLIN_COMPAT: each line of Moblin's Swift files the
 * map cites, with text it must contain. tests/moblin-compat.test.ts checks them
 * when a local Moblin source checkout is provided.
 */
export const MOBLIN_SOURCE_ANCHORS: readonly { readonly file: string; readonly line: number; readonly contains: string }[] = [
  { file: "ModelSettingsUrl.swift", line: 19, contains: "for stream in settings.streams ?? []" },
  { file: "ModelSettingsUrl.swift", line: 33, contains: "targetStream.url = stream.url.trim()" },
  { file: "ModelSettingsUrl.swift", line: 34, contains: "if stream.selected == true" },
  { file: "ModelSettingsUrl.swift", line: 43, contains: "if let video = stream.video" },
  { file: "ModelSettingsUrl.swift", line: 53, contains: "if let codec = video.codec" },
  { file: "ModelSettingsUrl.swift", line: 68, contains: "if let srt = stream.srt" },
  { file: "ModelSettingsUrl.swift", line: 69, contains: "if let latency = srt.latency" },
  { file: "ModelSettingsUrl.swift", line: 72, contains: "if let adaptiveBitrateEnabled = srt.adaptiveBitrateEnabled" },
  { file: "ModelSettingsUrl.swift", line: 75, contains: "if let dnsLookupStrategy = srt.dnsLookupStrategy" },
  { file: "ModelSettingsUrl.swift", line: 248, contains: "guard url.path.isEmpty" },
  { file: "ModelSettingsUrl.swift", line: 251, contains: "url.query(percentEncoded: false)" },
  { file: "ModelSettingsUrl.swift", line: 256, contains: "MoblinSettingsUrl.fromString(query: query)" },
  { file: "DeepLinkCreatorSettingsView.swift", line: 11, contains: "if stream.selected {" },
  { file: "DeepLinkCreatorSettingsView.swift", line: 104, contains: "addingPercentEncoding(withAllowedCharacters: CharacterSet.urlQueryAllowed)" },
  { file: "DeepLinkCreatorSettingsView.swift", line: 107, contains: 'replace("%7B", with: "{")' },
  { file: "DeepLinkCreatorSettingsView.swift", line: 108, contains: 'replace("%7D", with: "}")' },
  { file: "DeepLinkCreatorSettingsView.swift", line: 109, contains: 'replace("%5B", with: "[")' },
  { file: "DeepLinkCreatorSettingsView.swift", line: 110, contains: 'replace("%5D", with: "]")' },
  { file: "DeepLinkCreatorSettingsView.swift", line: 111, contains: 'replace("%22", with: "\\"")' },
  { file: "DeepLinkCreatorSettingsView.swift", line: 112, contains: 'deepLink = "moblin://?' },
  { file: "DeepLinkCreatorStreamSettingsView.swift", line: 110, contains: "latency >= 0" },
  { file: "SettingsDeepLinkCreator.swift", line: 71, contains: "adaptiveBitrateEnabled: Bool = true" },
  { file: "Settings.swift", line: 10, contains: "let defaultSrtLatency: Int32 = 3000" },
  { file: "Settings.swift", line: 476, contains: 'case system = "System"' },
  { file: "Settings.swift", line: 477, contains: 'case ipv4 = "IPv4"' },
  { file: "Settings.swift", line: 478, contains: 'case ipv6 = "IPv6"' },
  { file: "Settings.swift", line: 479, contains: 'case ipv4AndIpv6 = "IPv4 and IPv6"' },
];

// CharacterSet.urlQueryAllowed: RFC 3986 query characters.
const QUERY_ALLOWED = /[A-Za-z0-9\-._~!$&'()*+,;=:@/?]/;

/** The Moblin creator's encoding of the JSON query (DeepLinkCreatorSettingsView.swift l.104-112). */
export function encodeMoblinQuery(json: string): string {
  const bytes = new TextEncoder();
  let out = "";
  for (const ch of json) {
    if (QUERY_ALLOWED.test(ch)) {
      out += ch;
      continue;
    }
    for (const b of bytes.encode(ch)) out += "%" + b.toString(16).toUpperCase().padStart(2, "0");
  }
  return out.replaceAll("%7B", "{").replaceAll("%7D", "}").replaceAll("%5B", "[").replaceAll("%5D", "]").replaceAll("%22", '"');
}

export function moblinLink(settings: MoblinSettings): string {
  return "moblin://?" + encodeMoblinQuery(JSON.stringify(settings));
}
