/**
 * "Never a stream key in any public file", enforced. Heuristics that flag
 * anything in a stream-service document that looks like a credential: user
 * info in URLs, credential-named parameters with literal values, bearer
 * headers, private keys, JWTs, UUID or high-entropy tokens, and
 * credential-named fields. Shared by the validator, the discovery reader and
 * the leak tests. Pure and dependency-free.
 */

/** Parameter or field names that end in one of these words are credentials. */
export const CREDENTIAL_PARAM_WORDS = [
  "key", "token", "secret", "pass", "passwd", "password", "passphrase", "pwd",
  "sig", "signature", "auth", "authorization", "credential", "cred", "bearer", "cookie",
] as const;

export interface SecretFinding {
  readonly path: string;
  readonly rule:
    | "userinfo"
    | "credential-param"
    | "bearer"
    | "private-key"
    | "jwt"
    | "uuid"
    | "high-entropy"
    | "credential-name";
  readonly message: string;
}

const WORDS = CREDENTIAL_PARAM_WORDS.join("|");
const VALID_TEMPLATE_VAR = "(?:host|key|name|region)";
const VALID_TEMPLATE_EXPR_SRC = `\\{[./;?&]?${VALID_TEMPLATE_VAR}(?:,${VALID_TEMPLATE_VAR})*\\}`;
const VALID_TEMPLATE_EXPR_RE = new RegExp(VALID_TEMPLATE_EXPR_SRC, "g");
const CRED_PARAM_RE = new RegExp(
  `(?:[?&;,#]|#!::)([A-Za-z0-9_.-]*(?:${WORDS})s?)=(?!${VALID_TEMPLATE_EXPR_SRC}(?:[&,#;\\s"'}]|$))([^&,#;\\s"']*)`,
  "gi",
);
const BARE_CRED_PARAM_RE = new RegExp(
  `(?:^|\\s)([A-Za-z0-9_.-]*(?:${WORDS})s?)=(?!${VALID_TEMPLATE_EXPR_SRC}(?:[&,#;\\s"'}]|$))(?!value(?:[\\s,.;:)"']|$))([^&,#;\\s"']+)`,
  "gi",
);
const USERINFO_RE = /(?:^|[^A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#\s"'{}]*@/;
const BEARER_RE = /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/i;
const PRIVATE_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const PRIVATE_KEY_BLOCK_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const JWT_RE = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SEGMENTED_KEY_RE = /(?<![A-Za-z0-9])[A-Za-z0-9]{4}(?:-[A-Za-z0-9]{4}){3,4}(?![A-Za-z0-9])/g;
const PREFIXED_KEY_RE = /(?<![A-Za-z0-9])live_\d{5,}_[A-Za-z0-9]{12,}(?![A-Za-z0-9])/g;
const NAME_RE = new RegExp(`(?:^|[_-])(?:stream_?key|api_?key|private_?key|${WORDS}|keys|secrets|tokens|passphrases|credentials)(?:[_-]|$)`, "i");

/**
 * Fields the schema itself defines with credential-like names. Their values are
 * enums ("required", "per-stream", ...) or links, never secrets; the schema
 * checks that.
 */
const ALLOWED_NAMES: readonly RegExp[] = [
  /^\/auth$/,
  /^\/auth\/(?:key|get_key)$/,
  /^\/ingest\/\d+\/key_in$/,
  /^\/ingest\/\d+\/srt\/(?:passphrase|pbkeylen)$/,
  /^\/ingest\/\d+\/rist\/secret$/,
];

/** Shannon entropy in bits per character. */
export function shannonEntropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * Does this alphanumeric run look like a generated key? At least 16
 * characters, letters and at least two digits, and either three character
 * classes or a length of 20+, with entropy of 3 bits/char or more. Hex runs of
 * 16+ count too. Plain words, hostnames and dates don't.
 */
export function looksLikeKeyToken(token: string): boolean {
  if (token.length < 16) return false;
  const digits = (token.match(/[0-9]/g) ?? []).length;
  const lower = /[a-z]/.test(token);
  const upper = /[A-Z]/.test(token);
  const letters = token.length - digits;
  if (digits < 2 || letters < 2) return false;
  if (/^[0-9a-f]+$/i.test(token) && (lower !== upper)) return true;
  const classes = (lower ? 1 : 0) + (upper ? 1 : 0) + 1;
  if (shannonEntropy(token) < 3) return false;
  return classes >= 3 || token.length >= 20;
}

/** Remove only valid stream-service template expressions before looking for literal secrets. */
function stripTemplates(s: string): string {
  return s.replace(VALID_TEMPLATE_EXPR_RE, " ");
}

function isSegmentedKey(group: string): boolean {
  return looksLikeKeyToken(group.replaceAll("-", ""));
}

/** Findings for one string value. */
export function scanString(value: string, path: string): SecretFinding[] {
  const out: SecretFinding[] = [];
  const add = (rule: SecretFinding["rule"], message: string) => out.push({ path, rule, message: `secret: ${message}` });
  if (value.includes("@") && USERINFO_RE.test(value)) add("userinfo", "userinfo (user:password@) in URL");
  if (value.includes("=")) {
    CRED_PARAM_RE.lastIndex = 0;
    for (const m of value.matchAll(CRED_PARAM_RE)) {
      add("credential-param", `credential-like parameter '${redactText(m[1])}' has a literal value; use a template variable like {key}`);
    }
    BARE_CRED_PARAM_RE.lastIndex = 0;
    for (const m of value.matchAll(BARE_CRED_PARAM_RE)) {
      add("credential-param", `credential-like parameter '${redactText(m[1])}' has a literal value; use a template variable like {key}`);
    }
  }
  if (BEARER_RE.test(value)) add("bearer", "authorization header value");
  if (value.includes("-----") && PRIVATE_KEY_RE.test(value)) add("private-key", "private key block");
  if (value.includes("eyJ") && JWT_RE.test(value)) add("jwt", "JSON Web Token");
  const literal = value.includes("{") ? stripTemplates(value) : value;
  const hasDash = literal.includes("-");
  if (hasDash && UUID_RE.test(literal)) add("uuid", "UUID-shaped literal looks like a stream key");
  let foundHighEntropy = false;
  if (literal.includes("live_")) {
    PREFIXED_KEY_RE.lastIndex = 0;
    if (PREFIXED_KEY_RE.test(literal)) {
      add("high-entropy", "a prefixed literal looks like a stream key or token");
      foundHighEntropy = true;
    }
  }
  if (!foundHighEntropy && hasDash) {
    SEGMENTED_KEY_RE.lastIndex = 0;
    for (const m of literal.matchAll(SEGMENTED_KEY_RE)) {
      if (isSegmentedKey(m[0])) {
        add("high-entropy", `a ${m[0].length}-character segmented literal looks like a stream key or token`);
        foundHighEntropy = true;
        break;
      }
    }
  }
  if (!foundHighEntropy && literal.length >= 16) {
    for (const token of literal.split(/[^A-Za-z0-9]+/)) {
      if (looksLikeKeyToken(token)) {
        add("high-entropy", `a ${token.length}-character literal looks like a stream key or token`);
        break;
      }
    }
  }
  return out;
}

/**
 * Replace anything secret-looking in free text (error messages, logs) with
 * [redacted], so a validator never echoes the key it just caught.
 */
export function redactText(text: string): string {
  let out = text;
  if (out.includes("-----")) {
    out = out.replace(PRIVATE_KEY_BLOCK_RE, "[redacted private key]");
    out = out.replace(new RegExp(PRIVATE_KEY_RE.source, "g"), "[redacted private key]");
  }
  if (out.includes("@")) out = out.replace(/(:\/\/)[^/?#\s'"{}]*@/g, "$1[redacted]@");
  if (out.includes("eyJ")) out = out.replace(new RegExp(JWT_RE.source, "g"), "[redacted]");
  if (out.includes("-")) out = out.replace(new RegExp(UUID_RE.source, "gi"), "[redacted]");
  out = out.replace(new RegExp(BEARER_RE.source, "gi"), (m) => m.split(/\s+/)[0] + " [redacted]");
  if (out.includes("=")) {
    out = out.replace(CRED_PARAM_RE, (full: string, _name: string, value: string) =>
      value ? full.slice(0, full.length - value.length) + "[redacted]" : full,
    );
    out = out.replace(BARE_CRED_PARAM_RE, (full: string, _name: string, value: string) =>
      value ? full.slice(0, full.length - value.length) + "[redacted]" : full,
    );
  }
  if (out.includes("live_")) out = out.replace(PREFIXED_KEY_RE, "[redacted]");
  if (out.includes("-")) out = out.replace(SEGMENTED_KEY_RE, (grp) => (isSegmentedKey(grp) ? "[redacted]" : grp));
  return out.replace(/[A-Za-z0-9]+/g, (tok) => (looksLikeKeyToken(tok) ? "[redacted]" : tok));
}

function escapePointer(s: string): string {
  return s.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** Walk a JSON value and report everything that looks like a credential. */
export function scanForSecrets(value: unknown, path = ""): SecretFinding[] {
  if (typeof value === "string") return scanString(value, path);
  const out: SecretFinding[] = [];
  if (Array.isArray(value)) {
    value.forEach((v, i) => out.push(...scanForSecrets(v, `${path}/${i}`)));
    return out;
  }
  if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      const childPath = `${path}/${escapePointer(k)}`;
      if (NAME_RE.test(k) && !ALLOWED_NAMES.some((re) => re.test(childPath))) {
        out.push({ path: childPath, rule: "credential-name", message: `secret: credential-like property name '${redactText(k)}'` });
      }
      out.push(...scanString(k, childPath).filter((f) => f.rule === "high-entropy" || f.rule === "jwt" || f.rule === "uuid"));
      out.push(...scanForSecrets(v, childPath));
    }
  }
  return out;
}

/**
 * Every spelling a key could take in output text: raw, percent-encoded (once
 * and twice), JSON-escaped, form-encoded, and RFC 6570 simple-expanded. Used to
 * prove a key is absent from public output.
 */
const PLAIN_KEY_RE = /^[A-Za-z0-9\-._~]+$/;

export function keyForms(key: string): string[] {
  if (key.length === 0) return [];
  if (PLAIN_KEY_RE.test(key)) return [key];
  const forms = new Set<string>([key]);
  const once = encodeURIComponent(key);
  forms.add(once);
  forms.add(encodeURIComponent(once));
  forms.add(JSON.stringify(key).slice(1, -1));
  forms.add(once.replace(/%20/g, "+"));
  forms.add(once.replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()));
  return [...forms].filter((f) => f.length > 0);
}

/** True when any spelling of `key` (or a 12+ character window of it) appears in `text`. */
export function containsKey(text: string, key: string): boolean {
  if (keyForms(key).some((f) => text.includes(f))) return true;
  const chars = Array.from(key);
  if (chars.length >= 16) {
    for (let i = 0; i + 12 <= chars.length; i += 1) {
      const window = chars.slice(i, i + 12).join("");
      if (keyForms(window).some((f) => text.includes(f))) return true;
    }
  }
  return false;
}
