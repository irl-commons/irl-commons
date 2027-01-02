/**
 * Writes fixtures/valid/*.json, fixtures/invalid/*.json and fixtures/manifest.json.
 * Each fixture is one deliberate change to a small valid base document, so
 * every invalid fixture fails for exactly the reason in its "error" field.
 * The JSON files are the artifact; `node src/cli.ts fixtures test` and
 * tools/crosscheck.py read only them, never this script.
 *
 *   node scripts/gen-fixtures.ts           write the files
 *   node scripts/gen-fixtures.ts --check   exit 1 if the committed files differ
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

type Doc = Record<string, any>;
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** A small hosted service: two regions, SRTLA + RTMP, the concept note's example in v0 form. */
function base(): Doc {
  return {
    format: "stream-service",
    v: 0,
    id: "example-relay",
    name: "Example Relay",
    published_by: "provider",
    updated: "2026-11-23",
    docs: "https://relay.example.org/docs",
    deployment: "hosted",
    regions: [
      { id: "fra", label: "Frankfurt", host: "fra.relay.example.org" },
      { id: "ams", label: "Amsterdam", host: "ams.relay.example.org" },
    ],
    ingest: [
      {
        protocol: "srtla",
        generation: "srtla2",
        url: "srtla://{host}:5000",
        key_in: "streamid",
        srt: { streamid: "live_{key}", latency_ms: { min: 1000, default: 2000 } },
      },
      { protocol: "rtmp", url: "rtmp://{host}/live/{key}", key_in: "path" },
    ],
    auth: { key: "per-stream", get_key: "https://relay.example.org/account/keys" },
    outputs: [{ protocol: "srt", url: "srt://{host}:4000", srt: { streamid: "play_{key}" } }],
    stats: [{ shape: "openirl", url: "https://{host}/stats/play_{key}" }],
    limits: { max_bitrate_kbps: 20000, max_links: 4 },
  };
}

function selfHosted(): Doc {
  return {
    format: "stream-service",
    v: 0,
    id: "home-relay",
    name: "Home relay",
    published_by: "provider",
    updated: "2026-11-30",
    deployment: "self-hosted",
    ingest: [
      {
        protocol: "srt",
        url: "srt://{host}:4001",
        key_in: "streamid",
        srt: { streamid: "live_{key}", latency_ms: { default: 1500 } },
      },
    ],
    auth: { key: "self-chosen" },
  };
}

interface Valid {
  name: string;
  description: string;
  service: Doc;
}
interface Invalid {
  name: string;
  description: string;
  /** Substring of one of this kit's validator messages. */
  error: string;
  /** Which layer catches it: the JSON Schema alone, or only the rules layer. */
  layer: "schema" | "rules";
  /** Substring python-jsonschema reports, when it words it differently. */
  python_error?: string;
  /** Validate in reader mode (unknown fields are warnings). */
  mode?: "reader";
  service: Doc;
}

const valid: Valid[] = [];
const invalid: Invalid[] = [];
const ok = (name: string, description: string, edit: (d: Doc) => void, start: () => Doc = base) => {
  const service = start();
  edit(service);
  valid.push({ name, description, service });
};
const bad = (
  name: string,
  description: string,
  layer: Invalid["layer"],
  error: string,
  edit: (d: Doc) => void,
  extra: Partial<Pick<Invalid, "python_error" | "mode">> = {},
  start: () => Doc = base,
) => {
  const service = start();
  edit(service);
  invalid.push({ name, description, error, layer, ...extra, service });
};

// ---------------------------------------------------------------- valid
ok("minimal-self-hosted", "The smallest useful file: one SRT ingest on a server the user runs.", () => {}, selfHosted);
ok("concept-example", "The concept note's example: two regions, SRTLA (srtla2) and RTMP, a play output, OpenIRL stats.", () => {});
ok("haivision-streamid", "A stream ID in Haivision's #!:: access-control form, with a required passphrase.", (d) => {
  d.ingest[0].srt = {
    streamid: "#!::r=live/{key},m=publish",
    latency_ms: { min: 200, max: 8000, default: 1200 },
    passphrase: "required",
    pbkeylen: 32,
    mode: "caller",
  };
});
ok("rtmps-enhanced", "RTMPS with the key in the path and Enhanced RTMP codecs.", (d) => {
  d.ingest[1] = { protocol: "rtmps", url: "rtmps://{host}:443/live/{key}", key_in: "path", rtmp: { enhanced: true }, codecs: ["hevc", "av1", "aac"] };
});
ok("whip-bearer", "WHIP with a bearer token: the URL carries the stream name, never the key.", (d) => {
  d.ingest = [{ protocol: "whip", url: "https://{host}/whip/{name}", key_in: "bearer", codecs: ["h264", "opus"] }];
  d.outputs = [{ protocol: "whep", url: "https://{host}/whep/{name}" }];
  d.stats = [];
});
ok("rist-passphrase", "RIST Main Profile where the user's key is the pre-shared secret.", (d) => {
  d.ingest = [
    {
      protocol: "rist",
      url: "rist://{host}:6000",
      key_in: "passphrase",
      rist: { profile: "main", secret: "required", encryption: "aes-128", buffer_ms: { min: 100, max: 4000, default: 1000 } },
    },
  ];
});
ok("no-key-needed", "An open test ingest: auth.key is none and no template uses {key}.", (d) => {
  d.auth = { key: "none", note: "Open test ingest; anyone can watch." };
  d.ingest = [{ protocol: "srt", url: "srt://{host}:4001", key_in: "none", srt: { streamid: "test/{name}", latency_ms: { default: 2000 } } }];
  d.outputs = [{ protocol: "srt", url: "srt://{host}:4000", srt: { streamid: "play/{name}" } }];
  d.stats = [{ shape: "openirl", url: "https://{host}/stats/{name}" }];
});
ok("extensions", "Owner-prefixed extension fields whose names aren't credential words.", (d) => {
  d.x_acme_build = "2026.11.3";
  d.x_acme_keyframe_hint_s = 2;
  d.regions[0].x_acme_anycast = true;
  d.ingest[0].x_acme_tier = "standard";
});
ok("irl-commons-provenance", "Written by IRL Commons from public docs: checked_on and sources are present.", (d) => {
  d.published_by = "irl-commons";
  d.checked_on = "2026-11-20";
  d.sources = [{ label: "Example Relay setup guide", url: "https://relay.example.org/docs/setup" }];
});
ok("query-key", "The key in the URL query, as a template variable.", (d) => {
  d.ingest[1] = { protocol: "rtmp", url: "rtmp://{host}/live?streamkey={key}", key_in: "query" };
});
ok("form-style-query-key", "The key in a {?key} form-style query expression (RFC 6570 level 3).", (d) => {
  d.ingest[1] = { protocol: "whip", url: "https://{host}/whip{?key}", key_in: "query" };
});
ok("stats-shapes", "Stats in three shapes: SRT Live Server with a publisher, nginx with an application, and an owner extension.", (d) => {
  d.stats = [
    { shape: "srt-live-server", url: "https://{host}:8181/stats", publisher: "uplive.sls/live/{key}" },
    { shape: "nginx", url: "https://{host}/stat", application: "live" },
    { shape: "x_acme_v2", url: "https://api.relay.example.org/v2/{region}/stats" },
  ];
});
ok("region-scoped", "An ingest offered in one region only, and a stats URL using {region}.", (d) => {
  d.ingest[1].regions = ["fra"];
  d.stats = [{ shape: "openirl", url: "https://stats.relay.example.org/{region}/play_{key}", regions: ["fra", "ams"] }];
});
ok("unicode-labels", "Non-ASCII labels and long hyphenated words don't trip the secret heuristics.", (d) => {
  d.name = "Relais Zürich & São Paulo";
  d.regions = [
    { id: "zrh", label: "Zürich", host: "zrh-1a.relay.example.org" },
    { id: "gru", label: "São Paulo", host: "gru-2b.relay.example.org" },
  ];
  d.docs = "https://relay.example.org/docs/getting-started-with-bonded-streaming-2026";
  d.auth.note = "Keys are on the account page under Streams → Ingest settings.";
});
ok("haivision-standard-keys", "A #!:: stream ID using the standard u, r, s, t and m keys with template values.", (d) => {
  d.ingest[0].srt.streamid = "#!::u={name},r=live,s={key},t=stream,m=publish";
});
ok("control-and-status", "Control entries (name and docs only) and a stream-status endpoint.", (d) => {
  d.control = [
    { kind: "obs-websocket", name: "OBS remote via relay", docs: "https://relay.example.org/docs/obs" },
    { kind: "x_acme_remote", name: "Relay remote", docs: "https://relay.example.org/docs/remote" },
  ];
  d.status = { url: "https://{host}/status/{key}", format: "stream-status" };
});

// ---------------------------------------------------------------- invalid: structure
bad("missing-format", "No format field.", "schema", "'format' is a required property", (d) => delete d.format);
bad("wrong-version", "v is not 0.", "schema", "0 was expected", (d) => (d.v = 1));
bad("unknown-top-field", "A new top-level field without the x_<owner>_ prefix.", "schema", "does not match any of the regexes", (d) => (d.notes = "hello"));
bad("bad-id", "Upper-case id.", "schema", "does not match", (d) => (d.id = "Example_Relay"));
bad("impossible-date", "30 days in November is fine, 31 isn't.", "schema", "is not a 'date'", (d) => (d.updated = "2026-11-31"));
bad("hosted-without-regions", "A hosted service with no regions.", "schema", "'regions' is a required property", (d) => delete d.regions);
bad("self-hosted-with-regions", "A self-hosted service listing regions.", "schema", "False schema does not allow", (d) => {
  d.regions = [{ id: "home", label: "Home", host: "home.example.org" }];
}, {}, selfHosted);
bad("irl-commons-without-sources", "An IRL Commons description with no sources.", "schema", "'sources' is a required property", (d) => {
  d.published_by = "irl-commons";
  d.checked_on = "2026-11-20";
});
bad("srtla-without-generation", "SRTLA without its generation.", "schema", "'generation' is a required property", (d) => delete d.ingest[0].generation);
bad("wrong-scheme", "protocol srt with an rtmp:// URL.", "schema", "does not match", (d) => {
  d.ingest[0] = { protocol: "srt", url: "rtmp://{host}:4001", key_in: "streamid", srt: { streamid: "live_{key}" } };
});
bad("literal-host", "A literal hostname where {host} belongs: hosts come from regions.", "schema", "does not match", (d) => {
  d.ingest[0].url = "srtla://fra.relay.example.org:5000";
});
bad("unknown-template-variable", "A {user} variable outside the vocabulary.", "schema", "unknown variable 'user'", (d) => {
  d.ingest[1].url = "rtmp://{host}/live/{user}/{key}";
}, { python_error: "does not match" });
bad("reserved-expansion", "{+key} would let a key's '/' or '?' change the URL.", "schema", "does not match", (d) => {
  d.ingest[1].url = "rtmp://{host}/live/{+key}";
});
bad("template-syntax", "An unclosed expression.", "schema", "template: unclosed expression", (d) => {
  d.ingest[0].url = "srtla://{host:5000";
}, { python_error: "does not match" });
bad("latency-default-above-max", "Default latency above the maximum.", "rules", "range: default 9000 is above max 8000", (d) => {
  d.ingest[0].srt.latency_ms = { min: 1000, max: 8000, default: 9000 };
});
bad("duplicate-region-id", "Two regions with one id.", "rules", "ids: duplicate region id 'fra'", (d) => {
  d.regions[1].id = "fra";
});
bad("unknown-region-reference", "An ingest scoped to a region that isn't listed.", "rules", "ids: unknown region 'nyc'", (d) => {
  d.ingest[1].regions = ["nyc"];
});
bad("http-on-hosted", "A hosted service with http:// stats.", "rules", "insecure: http:// is only allowed for self-hosted deployments", (d) => {
  d.stats[0].url = "http://{host}/stats/play_{key}";
});
bad("key-in-none-with-key-auth", "key_in none while auth.key says per-stream.", "rules", "key: key_in is 'none' but auth.key is 'per-stream'", (d) => {
  d.ingest[0] = { protocol: "srt", url: "srt://{host}:4001", key_in: "none", srt: { streamid: "test", latency_ms: { default: 1500 } } };
});
bad("key-variable-without-auth", "{key} in a template although auth.key is none.", "rules", "key: {key} is used but auth.key is 'none'", (d) => {
  d.auth = { key: "none" };
  d.ingest = [{ protocol: "srt", url: "srt://{host}:4001", key_in: "none", srt: { streamid: "test" } }];
});
bad("key-in-streamid-but-path-declared", "The stream ID uses {key} but key_in says path.", "rules", "key: {key} is in the stream ID but key_in is 'path'", (d) => {
  d.ingest[0] = { protocol: "srt", url: "srt://{host}:4001/{key}", key_in: "path", srt: { streamid: "live_{key}" } };
});
bad("srt-params-on-rtmp", "SRT parameters on an RTMP ingest.", "schema", "False schema does not allow", (d) => {
  d.ingest[1].srt = { latency_ms: { default: 2000 } };
});
bad("price-in-limits", "Prices aren't part of a description.", "schema", "does not match any of the regexes", (d) => {
  d.limits.price_usd_month = 15;
});
bad("unknown-stats-shape", "A stats shape that isn't NOALBS-named or owner-prefixed.", "schema", "is not valid under any of the given schemas", (d) => {
  d.stats[0].shape = "grafana";
});
bad("sls-stats-without-publisher", "SRT Live Server stats need the publisher name.", "schema", "'publisher' is a required property", (d) => {
  d.stats[0] = { shape: "srt-live-server", url: "https://{host}:8181/stats" };
});
bad("bearer-key-in-url", "WHIP with a bearer token must not also put {key} in the URL.", "schema", "should not be valid under", (d) => {
  d.ingest = [{ protocol: "whip", url: "https://{host}/whip/{key}", key_in: "bearer" }];
});

// ---------------------------------------------------------------- invalid: secrets
bad("secret-literal-streamid", "A real-looking key typed into the stream ID instead of {key}.", "schema", "looks like a stream key", (d) => {
  d.ingest[0].srt.streamid = "live_8fK2xQ9mZ3pL7vB1nR4tW";
}, { python_error: "does not match" });
bad("secret-literal-rtmp-path", "A Twitch-style key pasted into the RTMP path.", "schema", "looks like a stream key", (d) => {
  d.ingest[1].url = "rtmp://{host}/live/live_123456789_AbC4dEf9GhIjK2lMn";
}, { python_error: "does not match" });
bad("secret-token-query", "A literal token query parameter next to {key}.", "schema", "secret: credential-like parameter 'token'", (d) => {
  d.ingest[1].url = "rtmp://{host}/live/{key}?token=abc123";
}, { python_error: "should not be valid under" });
bad("secret-userinfo", "user:password@ in an ingest URL.", "schema", "secret: userinfo", (d) => {
  d.ingest[1].url = "rtmp://streamer:hunter2@{host}/live/{key}";
}, { python_error: "does not match" });
bad("secret-passphrase-value", "The SRT passphrase itself instead of whether one is needed.", "schema", "is not one of", (d) => {
  d.ingest[0].srt.passphrase = "Sup3rSecretPassphrase2026";
});
bad("secret-extension-field", "An extension field named like a key.", "schema", "secret: credential-like property name 'x_acme_stream_key'", (d) => {
  d.x_acme_stream_key = "abc";
}, { python_error: "False schema does not allow" });
bad("secret-unknown-field-reader-mode", "Reader mode tolerates unknown fields, but not one named stream_key.", "rules", "secret: credential-like property name 'stream_key'", (d) => {
  d.stream_key = "abc";
}, { mode: "reader", python_error: "does not match any of the regexes" });
bad("secret-in-region-label", "A key smuggled into a free-text label.", "rules", "looks like a stream key", (d) => {
  d.regions[0].label = "Frankfurt 8fK2xQ9mZ3pL7vB1nR4t";
});
bad("secret-api-key-in-docs-link", "An api_key query parameter on the docs link.", "schema", "secret: credential-like parameter 'api_key'", (d) => {
  d.docs = "https://relay.example.org/docs?api_key=AbC123xyz789";
}, { python_error: "should not be valid under" });
bad("secret-token-in-fragment", "An OAuth-style token in a link fragment.", "schema", "secret: credential-like parameter 'access_token'", (d) => {
  d.auth.get_key = "https://relay.example.org/account/keys#access_token=abcdEFGH1234";
}, { python_error: "should not be valid under" });
bad("secret-bearer-in-note", "A bearer header (with a JWT) pasted into a note.", "rules", "secret: authorization header value", (d) => {
  d.auth.note = "Send Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJkZW1vIn0.c2ln with each request";
});
bad("secret-uuid-in-streamid", "A UUID-shaped key next to the {key} variable.", "rules", "secret: UUID-shaped literal", (d) => {
  d.ingest[0].srt.streamid = "#!::r=live/{key},u=550e8400-e29b-41d4-b716-446655440000";
});
bad("secret-streamid-pass-field", "A pass= field with a literal value in a #!:: stream ID.", "schema", "secret: credential-like parameter 'pass'", (d) => {
  d.ingest[0].srt.streamid = "#!::r=live/{key},pass=Hunter2Hunter2";
}, { python_error: "should not be valid under" });
bad("secret-private-key-in-extension", "A private key block in an extension value.", "rules", "secret: private key block", (d) => {
  d.x_acme_note = "-----BEGIN PRIVATE KEY----- MIIEvQIBADANBg -----END PRIVATE KEY-----";
});
bad("secret-hex-key-in-stats-url", "A hex key written into the stats URL.", "rules", "looks like a stream key", (d) => {
  d.stats[0].url = "https://{host}/stats/play_9f86d081884c7d659a2feaa0c55ad015";
});
bad("secret-literal-whip-path", "A WHIP URL whose path holds a literal token instead of {name}.", "rules", "looks like a stream key", (d) => {
  d.ingest = [{ protocol: "whip", url: "https://{host}/whip/Zx81Qw72Er63Ty54Ui45", key_in: "bearer" }];
});
bad("secret-braced-in-note", "A key wrapped in braces inside a note must not bypass the secret scan.", "rules", "looks like a stream key", (d) => {
  d.auth.note = "Use {8fK2xQ9mZ3pL7vB1nR4t} as your stream key";
});
bad("secret-braced-param-in-docs", "A braced non-template secret in a credential query parameter.", "schema", "secret: credential-like parameter 'token'", (d) => {
  d.docs = "https://relay.example.org/docs?token={mySecretToken99}";
}, { python_error: "should not be valid under" });
bad("secret-userinfo-in-note", "Embedded URL userinfo inside a note is caught even mid-string.", "rules", "secret: userinfo", (d) => {
  d.auth.note = "Connect to rtmp://user:hunter22@relay.example.org/live";
});
bad("secret-segmented-stream-key", "A hyphen-segmented stream key (4-4-4-4-4) in a stream ID.", "rules", "looks like a stream key", (d) => {
  d.ingest[0].srt.streamid = "live_{key}_7f3a-9k2m-p4q8-x1v6-w9z2";
});
bad("secret-twitch-style-key", "A prefixed live_<digits>_<random> stream key in a note.", "rules", "looks like a stream key", (d) => {
  d.auth.note = "Example key: live_123456789_AbCdEfGhIjKlMnOpQrSt";
});
bad("invalid-port-out-of-range", "An ingest URL port above 65535 is rejected by the rules layer.", "rules", "outside 1-65535", (d) => {
  d.ingest[0].url = "srtla://{host}:70000";
});

// ---------------------------------------------------------------- write
function pad(n: number) {
  return String(n).padStart(2, "0");
}
const files: Record<string, string[]> = { valid: [], invalid: [] };
const out = new Map<string, string>();
valid.forEach((v, i) => {
  const rel = `valid/${pad(i + 1)}-${v.name}.json`;
  files.valid.push(rel);
  out.set(rel, JSON.stringify({ description: v.description, service: v.service }, null, 2) + "\n");
});
invalid.forEach((v, i) => {
  const rel = `invalid/${pad(i + 1)}-${v.name}.json`;
  files.invalid.push(rel);
  const { name: _n, service, ...rest } = v;
  out.set(rel, JSON.stringify({ ...rest, service }, null, 2) + "\n");
});
const manifest = {
  format: "stream-service-fixtures",
  v: 0,
  suites: {
    valid: { capability: "validate", files: files.valid },
    invalid: { capability: "validate", files: files.invalid },
  },
};
out.set("manifest.json", JSON.stringify(manifest, null, 2) + "\n");

if (process.argv.includes("--check")) {
  // Compare with what is committed: same files, same bytes, nothing extra.
  const stale: string[] = [];
  for (const [rel, text] of out) {
    let current = "";
    try {
      current = readFileSync(join(ROOT, "fixtures", rel), "utf8");
    } catch {
      current = "";
    }
    if (current !== text) stale.push(rel);
  }
  for (const dir of ["valid", "invalid"]) {
    for (const f of readdirSync(join(ROOT, "fixtures", dir))) if (f.endsWith(".json") && !out.has(`${dir}/${f}`)) stale.push(`${dir}/${f} (extra)`);
  }
  if (stale.length) {
    console.error(`fixtures out of date: ${stale.join(", ")}; run node scripts/gen-fixtures.ts`);
    process.exit(1);
  }
  console.log(`fixtures up to date (${files.valid.length} valid, ${files.invalid.length} invalid)`);
} else {
  for (const dir of ["valid", "invalid"]) {
    mkdirSync(join(ROOT, "fixtures", dir), { recursive: true });
    for (const f of readdirSync(join(ROOT, "fixtures", dir))) if (f.endsWith(".json")) rmSync(join(ROOT, "fixtures", dir, f));
  }
  for (const [rel, text] of out) writeFileSync(join(ROOT, "fixtures", rel), text);
  console.log(`wrote ${files.valid.length} valid and ${files.invalid.length} invalid fixtures`);
}
