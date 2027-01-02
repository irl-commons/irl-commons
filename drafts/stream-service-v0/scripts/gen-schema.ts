/**
 * Builds schema/stream-service-v0.schema.json. The schema is written as data
 * here so the URL-template regex fragments are defined once; the committed
 * JSON is the artifact, and tests/schema.test.ts checks it matches this file.
 *
 *   node scripts/gen-schema.ts          write the schema
 *   node scripts/gen-schema.ts --check  exit 1 if the committed file differs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CREDENTIAL_PARAM_WORDS } from "../src/secrets.ts";

/** Template variables a stream-service template may use. */
export const TEMPLATE_VARS = ["host", "key", "name", "region"] as const;

const VAR = `(?:${TEMPLATE_VARS.join("|")})`;
// Simple, label, path, path-parameter and query expressions only: no "+" or "#"
// (those would let a key's '/', '?' or '#' change the URL's structure) and no
// prefix or explode modifiers.
const EXPR = `\\{[./;?&]?${VAR}(?:,${VAR})*\\}`;
// RFC 6570 literal characters, minus '%' unless it starts a %XX triplet.
const LIT = `[^\\s{}"'<>\\\\^\`|%]|%[0-9A-Fa-f]{2}`;
const BODY = `(?:${LIT}|${EXPR})*`;
const PORT = `(?::[0-9]{1,5})?`;
const HOSTNAME = "(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?";

/** A URL template whose authority is exactly `{host}` plus an optional port. */
const hostTemplate = (schemes: string) => `^(?:${schemes})://\\{host\\}${PORT}(?:[/?]${BODY})?$`;
/** A URL template whose host is `{host}` or a literal hostname. */
const anyHostTemplate = (schemes: string) => `^(?:${schemes})://(?:\\{host\\}|${HOSTNAME})${PORT}(?:[/?]${BODY})?$`;

const STREAMID = `^(?:[\\x21-\\x7a|~]|${EXPR})*$`;

// Credential-looking names. Case-insensitive by spelling out both cases, since
// JSON Schema patterns have no flags.
const ci = (word: string) =>
  word
    .split("")
    .map((c) => (/[a-z]/.test(c) ? `[${c.toUpperCase()}${c}]` : c))
    .join("");
const CRED_WORDS = `(?:${CREDENTIAL_PARAM_WORDS.map(ci).join("|")})`;
/**
 * `?key=literal`, `&stream_token=literal`, `#!::pass=literal`, `,secret=literal`:
 * a parameter whose name ends in a credential word, with a literal value. `?key={key}`
 * is fine, and so are `pbkeylen=` or `keyframe=`, whose names don't end in one.
 */
const CRED_PARAM = `(?:[?&;,#]|#!::)[A-Za-z0-9_.-]*${CRED_WORDS}[Ss]?=(?!${EXPR}(?:[&,#;\\s]|$))`;
const USERINFO = "[A-Za-z][A-Za-z0-9+.-]*://[^/?#\\s]*@";

const EXT = "^x_[a-z0-9]+_[a-z0-9_]+$";
const SECRET_EXT =
  "^x_[a-z0-9]+_(?:[a-z0-9_]*_)?(?:key|keys|stream_?key|secret|secrets|token|tokens|password|passwd|passphrase|pass|pwd|credential|credentials|bearer|auth|authorization|api_?key|private_?key|cookie)(?:_[a-z0-9_]*)?$";

const ext = { [EXT]: true, [SECRET_EXT]: false } as const;

const noSecretsIn = (what: string) => [
  {
    $comment: `No user:password@ in ${what}.`,
    not: { pattern: USERINFO },
  },
  {
    $comment: `No credential-named parameter with a literal value in ${what}; use a template variable.`,
    not: { pattern: CRED_PARAM },
  },
];

const latencyRange = (min: number, max: number, what: string) => ({
  type: "object",
  description: `${what} in milliseconds. min <= default <= max is checked by the rules layer.`,
  properties: {
    min: { type: "integer", minimum: min, maximum: max },
    max: { type: "integer", minimum: min, maximum: max },
    default: { type: "integer", minimum: min, maximum: max },
  },
  required: ["default"],
  additionalProperties: false,
});

const keyVarInUrl = `\\{[./;?&]?(?:${VAR},)*key[,}]`;

export function buildSchema(): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://irlcommons.org/schemas/stream-service/v0.json",
    title: "stream-service description, v0 (draft)",
    description:
      "What an ingest or relay service takes in, how its stream IDs and keys are shaped, where its stats are and which regions it has. Producer schema: unknown fields are errors and extensions must start with x_<owner>_; readers must also accept unknown fields. Never a stream key: key positions are only the {key} template variable, filled on the user's device. Templates are RFC 6570 URI templates over the variables host, key, name and region.",
    type: "object",
    required: ["format", "v", "id", "name", "published_by", "updated", "deployment", "ingest", "auth"],
    properties: {
      format: { const: "stream-service" },
      v: { const: 0 },
      id: { $ref: "#/$defs/id", description: "Stable id, matching the services.json id where one exists." },
      name: { type: "string", minLength: 1, maxLength: 80 },
      summary: { type: "string", minLength: 1, maxLength: 200 },
      published_by: {
        description: "Who wrote this file: the provider itself, or IRL Commons from the provider's public docs.",
        enum: ["provider", "irl-commons"],
      },
      updated: { $ref: "#/$defs/date" },
      checked_on: { $ref: "#/$defs/date", description: "When the facts were last checked against the sources. Required for irl-commons descriptions." },
      sources: { type: "array", minItems: 1, maxItems: 16, items: { $ref: "#/$defs/source" } },
      docs: { $ref: "#/$defs/https_url" },
      deployment: {
        description: "hosted: the provider runs it and lists regions. self-hosted: the user runs it and supplies {host}.",
        enum: ["hosted", "self-hosted"],
      },
      regions: { type: "array", minItems: 1, maxItems: 32, items: { $ref: "#/$defs/region" } },
      ingest: { type: "array", minItems: 1, maxItems: 16, items: { $ref: "#/$defs/ingest" } },
      auth: { $ref: "#/$defs/auth" },
      outputs: { type: "array", maxItems: 16, items: { $ref: "#/$defs/output" } },
      stats: { type: "array", maxItems: 8, items: { $ref: "#/$defs/stats" } },
      status: { $ref: "#/$defs/status" },
      control: { type: "array", maxItems: 8, items: { $ref: "#/$defs/control" } },
      limits: { $ref: "#/$defs/limits" },
    },
    patternProperties: ext,
    additionalProperties: false,
    allOf: [
      {
        $comment: "IRL Commons descriptions say when and from what they were written.",
        if: { properties: { published_by: { const: "irl-commons" } }, required: ["published_by"] },
        then: { required: ["checked_on", "sources"] },
      },
      {
        $comment: "Hosted services list their regions; self-hosted ones take {host} from the user.",
        if: { properties: { deployment: { const: "hosted" } }, required: ["deployment"] },
        then: { required: ["regions"] },
        else: { properties: { regions: false } },
      },
    ],
    $defs: {
      id: { type: "string", pattern: "^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$" },
      date: { type: "string", format: "date", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" },
      label: { type: "string", minLength: 1, maxLength: 64 },
      https_url: {
        type: "string",
        maxLength: 512,
        pattern: `^https://${HOSTNAME}${PORT}(?:[/?#][^\\s"'<>\\\\^\`{|}]*)?$`,
        allOf: noSecretsIn("links"),
      },
      hostname: {
        type: "string",
        maxLength: 253,
        pattern: `^${HOSTNAME}$`,
      },
      source: {
        type: "object",
        required: ["label", "url"],
        properties: { label: { type: "string", minLength: 1, maxLength: 120 }, url: { $ref: "#/$defs/https_url" } },
        additionalProperties: false,
      },
      region: {
        type: "object",
        description: "A place to send to. Apps may probe RTT to each host and pick.",
        required: ["id", "label", "host"],
        properties: {
          id: { $ref: "#/$defs/id" },
          label: { $ref: "#/$defs/label" },
          host: { $ref: "#/$defs/hostname" },
        },
        patternProperties: ext,
        additionalProperties: false,
      },
      template_url: {
        type: "string",
        maxLength: 512,
        allOf: noSecretsIn("templates"),
      },
      streamid_template: {
        type: "string",
        description: "SRT stream ID template: the receiver's own convention (live_{key}, uplive.sls/live/{key}) or Haivision's #!:: key=value form.",
        maxLength: 512,
        pattern: STREAMID,
        allOf: noSecretsIn("stream IDs"),
      },
      srt: {
        type: "object",
        properties: {
          streamid: { $ref: "#/$defs/streamid_template" },
          latency_ms: latencyRange(20, 60000, "SRT receive latency"),
          passphrase: {
            description: "Whether the receiver needs an SRT passphrase. Never the passphrase itself.",
            enum: ["none", "optional", "required"],
          },
          pbkeylen: { enum: [16, 24, 32] },
          mode: { const: "caller" },
        },
        patternProperties: ext,
        additionalProperties: false,
      },
      rist: {
        type: "object",
        properties: {
          profile: { enum: ["simple", "main", "advanced"] },
          buffer_ms: latencyRange(50, 30000, "RIST receive buffer"),
          secret: {
            description: "Whether the receiver needs a RIST pre-shared secret. Never the secret itself.",
            enum: ["none", "optional", "required"],
          },
          encryption: { enum: ["aes-128", "aes-256"] },
        },
        required: ["profile"],
        patternProperties: ext,
        additionalProperties: false,
      },
      ingest: {
        type: "object",
        description: "One way to send a stream in.",
        required: ["protocol", "url", "key_in"],
        properties: {
          id: { $ref: "#/$defs/id" },
          label: { $ref: "#/$defs/label" },
          protocol: { enum: ["srt", "srtla", "rtmp", "rtmps", "rist", "whip"] },
          generation: {
            description: "SRTLA generation: srtla2 is incompatible with the original (srtla1).",
            enum: ["srtla1", "srtla2"],
          },
          url: { $ref: "#/$defs/template_url" },
          key_in: {
            description: "Where the user's key goes: the SRT stream ID, the URL path, the URL query, a WHIP bearer token, the SRT/RIST passphrase, or nowhere.",
            enum: ["streamid", "path", "query", "bearer", "passphrase", "none"],
          },
          regions: { type: "array", minItems: 1, uniqueItems: true, items: { $ref: "#/$defs/id" } },
          srt: { $ref: "#/$defs/srt" },
          rist: { $ref: "#/$defs/rist" },
          rtmp: {
            type: "object",
            properties: { enhanced: { type: "boolean", description: "Accepts Enhanced RTMP (HEVC, AV1, Opus)." } },
            additionalProperties: false,
          },
          codecs: {
            type: "array",
            description: "Accepted codecs, preferred first.",
            uniqueItems: true,
            minItems: 1,
            items: { enum: ["h264", "hevc", "av1", "aac", "opus"] },
          },
          max_bitrate_kbps: { type: "integer", minimum: 100, maximum: 1000000 },
        },
        patternProperties: ext,
        additionalProperties: false,
        allOf: [
          {
            if: { properties: { protocol: { const: "srt" } }, required: ["protocol"] },
            then: { properties: { url: { pattern: hostTemplate("srt") } }, required: ["srt"] },
          },
          {
            if: { properties: { protocol: { const: "srtla" } }, required: ["protocol"] },
            then: { properties: { url: { pattern: hostTemplate("srtla") } }, required: ["srt", "generation"] },
          },
          {
            if: { properties: { protocol: { const: "rtmp" } }, required: ["protocol"] },
            then: { properties: { url: { pattern: hostTemplate("rtmp") } } },
          },
          {
            if: { properties: { protocol: { const: "rtmps" } }, required: ["protocol"] },
            then: { properties: { url: { pattern: hostTemplate("rtmps") } } },
          },
          {
            if: { properties: { protocol: { const: "rist" } }, required: ["protocol"] },
            then: { properties: { url: { pattern: hostTemplate("rist") } }, required: ["rist"] },
          },
          {
            if: { properties: { protocol: { const: "whip" } }, required: ["protocol"] },
            then: {
              properties: { url: { pattern: hostTemplate("https?") }, key_in: { enum: ["bearer", "path", "query", "none"] } },
            },
          },
          {
            $comment: "SRT parameters and the SRTLA generation only make sense for SRT and SRTLA.",
            if: { properties: { protocol: { enum: ["srt", "srtla"] } }, required: ["protocol"] },
            else: { properties: { srt: false, generation: false } },
          },
          {
            if: { properties: { protocol: { const: "rist" } }, required: ["protocol"] },
            else: { properties: { rist: false } },
          },
          {
            if: { properties: { protocol: { enum: ["rtmp", "rtmps"] } }, required: ["protocol"] },
            else: { properties: { rtmp: false } },
          },
          {
            if: { properties: { protocol: { const: "srtla" } }, required: ["protocol"] },
            else: { properties: { generation: false } },
          },
          {
            $comment: "A key in the stream ID must be the {key} variable, never a literal.",
            if: { properties: { key_in: { const: "streamid" } }, required: ["key_in"] },
            then: {
              required: ["srt"],
              properties: {
                protocol: { enum: ["srt", "srtla"] },
                srt: { required: ["streamid"], properties: { streamid: { pattern: "\\{key\\}" } } },
              },
            },
          },
          {
            $comment: "A key in the URL path must be the {key} variable in the path.",
            if: { properties: { key_in: { const: "path" } }, required: ["key_in"] },
            then: { properties: { url: { pattern: `^[a-z]+://\\{host\\}${PORT}/[^?]*${keyVarInUrl}` } } },
          },
          {
            $comment: "A key in the URL query must be the {key} variable after the '?' (or a {?key} expression).",
            if: { properties: { key_in: { const: "query" } }, required: ["key_in"] },
            then: { properties: { url: { pattern: `(?:\\?[^#]*\\{key\\}|\\{[?&](?:${VAR},)*key[,}])` } } },
          },
          {
            $comment: "When the key goes elsewhere (bearer token, passphrase, nowhere), the URL must not carry it.",
            if: { properties: { key_in: { enum: ["bearer", "passphrase", "none"] } }, required: ["key_in"] },
            then: { properties: { url: { not: { pattern: keyVarInUrl } } } },
          },
          {
            if: {
              properties: { key_in: { const: "passphrase" }, protocol: { enum: ["srt", "srtla"] } },
              required: ["key_in", "protocol"],
            },
            then: { properties: { srt: { required: ["passphrase"], properties: { passphrase: { const: "required" } } } } },
          },
          {
            if: { properties: { key_in: { const: "passphrase" }, protocol: { const: "rist" } }, required: ["key_in", "protocol"] },
            then: { properties: { rist: { required: ["secret"], properties: { secret: { const: "required" } } } } },
          },
          {
            if: { properties: { key_in: { const: "passphrase" } }, required: ["key_in"] },
            then: { properties: { protocol: { enum: ["srt", "srtla", "rist"] } } },
          },
        ],
      },
      output: {
        type: "object",
        description: "A play or pull URL, for OBS or a preview. May use {key} (play_{key}); filled on the user's device like ingest.",
        required: ["protocol", "url"],
        properties: {
          id: { $ref: "#/$defs/id" },
          label: { $ref: "#/$defs/label" },
          protocol: { enum: ["srt", "rtmp", "rtsp", "whep", "hls", "rist"] },
          url: { $ref: "#/$defs/template_url", pattern: hostTemplate("srt|rtmps?|rtsps?|https?|rist") },
          srt: {
            type: "object",
            properties: { streamid: { $ref: "#/$defs/streamid_template" } },
            additionalProperties: false,
          },
          regions: { type: "array", minItems: 1, uniqueItems: true, items: { $ref: "#/$defs/id" } },
        },
        patternProperties: ext,
        additionalProperties: false,
      },
      stats: {
        type: "object",
        description: "A stats endpoint and its shape, named the way NOALBS names its stream server types, so a switcher knows which parser to use.",
        required: ["shape", "url"],
        properties: {
          shape: {
            anyOf: [
              { enum: ["openirl", "srt-live-server", "belabox", "mediamtx", "nginx", "node-media-server", "xiu", "rist"] },
              { type: "string", pattern: EXT },
            ],
          },
          url: { $ref: "#/$defs/template_url", pattern: anyHostTemplate("https?") },
          publisher: { $ref: "#/$defs/streamid_template", description: "The publisher name the stats are keyed by (SRT Live Server and BELABOX shapes)." },
          application: { type: "string", pattern: "^[A-Za-z0-9_-]{1,64}$", description: "RTMP application name (nginx, node-media-server and xiu shapes)." },
          label: { $ref: "#/$defs/label" },
          regions: { type: "array", minItems: 1, uniqueItems: true, items: { $ref: "#/$defs/id" } },
        },
        patternProperties: ext,
        additionalProperties: false,
        allOf: [
          {
            if: { properties: { shape: { enum: ["srt-live-server", "belabox"] } }, required: ["shape"] },
            then: { required: ["publisher"] },
          },
          {
            if: { properties: { shape: { enum: ["nginx", "node-media-server", "xiu"] } }, required: ["shape"] },
            then: { required: ["application"] },
          },
        ],
      },
      status: {
        type: "object",
        description: "A stream-status endpoint for this service.",
        required: ["url"],
        properties: {
          url: { $ref: "#/$defs/template_url", pattern: anyHostTemplate("https") },
          format: { const: "stream-status" },
        },
        additionalProperties: false,
      },
      control: {
        type: "object",
        description: "A way to control the stream through the service. Name and docs link only.",
        required: ["kind", "name", "docs"],
        properties: {
          kind: {
            anyOf: [
              { enum: ["obs-websocket", "rest", "openapi", "belabox-cloud-remote"] },
              { type: "string", pattern: EXT },
            ],
          },
          name: { $ref: "#/$defs/label" },
          docs: { $ref: "#/$defs/https_url" },
        },
        additionalProperties: false,
      },
      limits: {
        type: "object",
        description: "Limits and plan names with a docs link. No prices.",
        properties: {
          max_bitrate_kbps: { type: "integer", minimum: 100, maximum: 1000000 },
          max_links: { type: "integer", minimum: 1, maximum: 32 },
          plans: {
            type: "array",
            maxItems: 16,
            items: {
              type: "object",
              required: ["name", "docs"],
              properties: { name: { $ref: "#/$defs/label" }, docs: { $ref: "#/$defs/https_url" } },
              additionalProperties: false,
            },
          },
        },
        patternProperties: ext,
        additionalProperties: false,
      },
      auth: {
        type: "object",
        description: "How a user gets a key. Never the key.",
        required: ["key"],
        properties: {
          key: {
            description: "per-stream and per-account keys are issued by the service; self-chosen means the user picks a stream name; none means no key.",
            enum: ["per-stream", "per-account", "self-chosen", "none"],
          },
          get_key: { $ref: "#/$defs/https_url", description: "Where a user gets a key." },
          note: { type: "string", minLength: 1, maxLength: 200 },
        },
        additionalProperties: false,
        allOf: [
          {
            if: { properties: { key: { enum: ["per-stream", "per-account"] } }, required: ["key"] },
            then: { required: ["get_key"] },
          },
        ],
      },
    },
  };
}

export const SCHEMA_PATH = fileURLToPath(new URL("../schema/stream-service-v0.schema.json", import.meta.url));

export function renderSchema(): string {
  return JSON.stringify(buildSchema(), null, 2) + "\n";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = renderSchema();
  if (process.argv.includes("--check")) {
    const current = readFileSync(SCHEMA_PATH, "utf8");
    if (current !== text) {
      console.error("schema/stream-service-v0.schema.json is out of date: run node scripts/gen-schema.ts");
      process.exit(1);
    }
    console.log("schema up to date");
  } else {
    writeFileSync(SCHEMA_PATH, text);
    console.log(`wrote ${SCHEMA_PATH}`);
  }
}
