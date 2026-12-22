/** TypeScript view of a valid stream-service v0 document (see schema/stream-service-v0.schema.json). */

export type Protocol = "srt" | "srtla" | "rtmp" | "rtmps" | "rist" | "whip";
export type KeyIn = "streamid" | "path" | "query" | "bearer" | "passphrase" | "none";
export type Need = "none" | "optional" | "required";
export type StatsShape =
  | "openirl"
  | "srt-live-server"
  | "belabox"
  | "mediamtx"
  | "nginx"
  | "node-media-server"
  | "xiu"
  | "rist"
  | `x_${string}`;

export interface Range {
  readonly min?: number;
  readonly max?: number;
  readonly default: number;
}

export interface Region {
  readonly id: string;
  readonly label: string;
  readonly host: string;
}

export interface SrtParams {
  readonly streamid?: string;
  readonly latency_ms?: Range;
  readonly passphrase?: Need;
  readonly pbkeylen?: 16 | 24 | 32;
  readonly mode?: "caller";
}

export interface RistParams {
  readonly profile: "simple" | "main" | "advanced";
  readonly buffer_ms?: Range;
  readonly secret?: Need;
  readonly encryption?: "aes-128" | "aes-256";
}

export interface Ingest {
  readonly id?: string;
  readonly label?: string;
  readonly protocol: Protocol;
  readonly generation?: "srtla1" | "srtla2";
  readonly url: string;
  readonly key_in: KeyIn;
  readonly regions?: readonly string[];
  readonly srt?: SrtParams;
  readonly rist?: RistParams;
  readonly rtmp?: { readonly enhanced?: boolean };
  readonly codecs?: readonly ("h264" | "hevc" | "av1" | "aac" | "opus")[];
  readonly max_bitrate_kbps?: number;
}

export interface Output {
  readonly id?: string;
  readonly label?: string;
  readonly protocol: "srt" | "rtmp" | "rtsp" | "whep" | "hls" | "rist";
  readonly url: string;
  readonly srt?: { readonly streamid?: string };
  readonly regions?: readonly string[];
}

export interface Stats {
  readonly shape: StatsShape;
  readonly url: string;
  readonly publisher?: string;
  readonly application?: string;
  readonly label?: string;
  readonly regions?: readonly string[];
}

export interface ServiceDoc {
  readonly format: "stream-service";
  readonly v: 0;
  readonly id: string;
  readonly name: string;
  readonly summary?: string;
  readonly published_by: "provider" | "irl-commons";
  readonly updated: string;
  readonly checked_on?: string;
  readonly sources?: readonly { readonly label: string; readonly url: string }[];
  readonly docs?: string;
  readonly deployment: "hosted" | "self-hosted";
  readonly regions?: readonly Region[];
  readonly ingest: readonly Ingest[];
  readonly auth: {
    readonly key: "per-stream" | "per-account" | "self-chosen" | "none";
    readonly get_key?: string;
    readonly note?: string;
  };
  readonly outputs?: readonly Output[];
  readonly stats?: readonly Stats[];
  readonly status?: { readonly url: string; readonly format?: "stream-status" };
  readonly control?: readonly { readonly kind: string; readonly name: string; readonly docs: string }[];
  readonly limits?: {
    readonly max_bitrate_kbps?: number;
    readonly max_links?: number;
    readonly plans?: readonly { readonly name: string; readonly docs: string }[];
  };
}
