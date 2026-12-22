/**
 * RFC 6570 URI Template expansion, levels 1 to 4, plus a small reverse matcher
 * for the simple `{var}` and `{+var}` forms used by stream-service templates.
 *
 * Zero dependencies and no I/O, so the same file runs in Node, Bun and the
 * offline browser workbench.
 */

export type TemplateScalar = string | number | boolean;
export type TemplateValue =
  | TemplateScalar
  | null
  | undefined
  | readonly TemplateScalar[]
  | { readonly [name: string]: TemplateScalar | null | undefined };
export type TemplateVars = { readonly [name: string]: TemplateValue };

export class TemplateError extends Error {
  readonly position: number;
  constructor(message: string, position: number) {
    super(`${message} (at offset ${position})`);
    this.name = "TemplateError";
    this.position = position;
  }
}

interface Operator {
  readonly first: string;
  readonly sep: string;
  readonly named: boolean;
  readonly ifemp: string;
  readonly allowReserved: boolean;
}

// RFC 6570 Appendix A, table of operator behaviour.
const OPERATORS: { readonly [op: string]: Operator } = {
  "": { first: "", sep: ",", named: false, ifemp: "", allowReserved: false },
  "+": { first: "", sep: ",", named: false, ifemp: "", allowReserved: true },
  ".": { first: ".", sep: ".", named: false, ifemp: "", allowReserved: false },
  "/": { first: "/", sep: "/", named: false, ifemp: "", allowReserved: false },
  ";": { first: ";", sep: ";", named: true, ifemp: "", allowReserved: false },
  "?": { first: "?", sep: "&", named: true, ifemp: "=", allowReserved: false },
  "&": { first: "&", sep: "&", named: true, ifemp: "=", allowReserved: false },
  "#": { first: "#", sep: ",", named: false, ifemp: "", allowReserved: true },
};

// Operators RFC 6570 section 2.2 reserves for future extensions.
const RESERVED_OPERATORS = new Set(["=", ",", "!", "@", "|"]);

export interface VarSpec {
  readonly name: string;
  readonly explode: boolean;
  /** Prefix length in characters, or 0 for no prefix modifier. */
  readonly prefix: number;
}

export interface Expression {
  readonly kind: "expression";
  readonly operator: string;
  readonly vars: readonly VarSpec[];
  readonly raw: string;
  readonly start: number;
}

export interface Literal {
  readonly kind: "literal";
  readonly text: string;
  readonly start: number;
}

export type TemplatePart = Literal | Expression;

const UNRESERVED = /^[A-Za-z0-9\-._~]$/;
const RESERVED = /^[:/?#[\]@!$&'()*+,;=]$/;
const VARNAME = /^(?:[A-Za-z0-9_]|%[0-9A-Fa-f]{2})(?:\.?(?:[A-Za-z0-9_]|%[0-9A-Fa-f]{2}))*$/;
// Characters RFC 6570 section 2.1 excludes from literals.
const LITERAL_FORBIDDEN = /[\u0000- "'<>\\^`|]/;

/** Parse a template into literal and expression parts. Throws TemplateError. */
export function parseTemplate(template: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let i = 0;
  let literalStart = 0;
  let literal = "";
  const flush = () => {
    if (literal.length > 0) parts.push({ kind: "literal", text: literal, start: literalStart });
    literal = "";
  };
  while (i < template.length) {
    const ch = template[i];
    if (ch === "{") {
      flush();
      const close = template.indexOf("}", i + 1);
      if (close < 0) throw new TemplateError("unclosed expression", i);
      const body = template.slice(i + 1, close);
      if (body.includes("{")) throw new TemplateError("nested '{' in expression", i);
      parts.push(parseExpression(body, i));
      i = close + 1;
      literalStart = i;
      continue;
    }
    if (ch === "}") throw new TemplateError("unmatched '}'", i);
    if (literal.length === 0) literalStart = i;
    if (ch === "%" && !/^%[0-9A-Fa-f]{2}$/.test(template.slice(i, i + 3))) {
      throw new TemplateError("'%' not followed by two hex digits", i);
    }
    if (LITERAL_FORBIDDEN.test(ch)) throw new TemplateError(`character ${JSON.stringify(ch)} not allowed in a literal`, i);
    literal += ch;
    i += 1;
  }
  flush();
  return parts;
}

function parseExpression(body: string, start: number): Expression {
  if (body.length === 0) throw new TemplateError("empty expression", start);
  let operator = "";
  let rest = body;
  const first = body[0];
  if (first in OPERATORS && first !== "") {
    operator = first;
    rest = body.slice(1);
  } else if (RESERVED_OPERATORS.has(first)) {
    throw new TemplateError(`operator '${first}' is reserved`, start);
  }
  if (rest.length === 0) throw new TemplateError("expression has no variables", start);
  const vars = rest.split(",").map((spec): VarSpec => {
    let name = spec;
    let explode = false;
    let prefix = 0;
    const colon = spec.indexOf(":");
    if (spec.endsWith("*")) {
      explode = true;
      name = spec.slice(0, -1);
    } else if (colon >= 0) {
      name = spec.slice(0, colon);
      const len = spec.slice(colon + 1);
      if (!/^[1-9][0-9]{0,3}$/.test(len)) throw new TemplateError(`bad prefix length '${len}'`, start);
      prefix = Number(len);
    }
    if (!VARNAME.test(name)) throw new TemplateError(`bad variable name '${name}'`, start);
    return { name, explode, prefix };
  });
  return { kind: "expression", operator, vars, raw: `{${body}}`, start };
}

const encoder = new TextEncoder();

function pctEncodeChar(ch: string): string {
  let out = "";
  for (const byte of encoder.encode(ch)) out += "%" + byte.toString(16).toUpperCase().padStart(2, "0");
  return out;
}

/** Encode a value: unreserved characters pass; with allowReserved, reserved characters and existing %XX triplets pass too. */
export function encodeValue(value: string, allowReserved: boolean): string {
  let out = "";
  const chars = Array.from(value);
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (UNRESERVED.test(ch)) {
      out += ch;
    } else if (allowReserved && RESERVED.test(ch)) {
      out += ch;
    } else if (allowReserved && ch === "%" && /^[0-9A-Fa-f]{2}$/.test((chars[i + 1] ?? "") + (chars[i + 2] ?? ""))) {
      out += ch + chars[i + 1] + chars[i + 2];
      i += 2;
    } else {
      out += pctEncodeChar(ch);
    }
  }
  return out;
}

function encodeLiteral(text: string): string {
  let out = "";
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (ch === "%") {
      out += ch + chars[i + 1] + chars[i + 2];
      i += 2;
    } else if (UNRESERVED.test(ch) || RESERVED.test(ch)) {
      out += ch;
    } else {
      out += pctEncodeChar(ch);
    }
  }
  return out;
}

function isScalar(v: TemplateValue): v is TemplateScalar {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

function definedPairs(v: { readonly [name: string]: TemplateScalar | null | undefined }): [string, string][] {
  const out: [string, string][] = [];
  for (const [k, val] of Object.entries(v)) {
    if (val !== null && val !== undefined) out.push([k, String(val)]);
  }
  return out;
}

function expandExpression(expr: Expression, vars: TemplateVars): string {
  const op = OPERATORS[expr.operator];
  const pieces: string[] = [];
  for (const spec of expr.vars) {
    const value = Object.prototype.hasOwnProperty.call(vars, spec.name) ? vars[spec.name] : undefined;
    if (value === null || value === undefined) continue;
    const enc = (s: string) => encodeValue(s, op.allowReserved);
    if (isScalar(value)) {
      let s = String(value);
      if (spec.prefix > 0) s = Array.from(s).slice(0, spec.prefix).join("");
      if (op.named) pieces.push(spec.name + (s === "" ? op.ifemp : "=" + enc(s)));
      else pieces.push(enc(s));
      continue;
    }
    if (spec.prefix > 0) {
      throw new TemplateError(`prefix modifier on composite variable '${spec.name}'`, expr.start);
    }
    const isList = Array.isArray(value);
    const list = isList ? (value as readonly TemplateScalar[]).map(String) : [];
    const pairs = isList ? [] : definedPairs(value as { readonly [name: string]: TemplateScalar | null | undefined });
    if (isList ? list.length === 0 : pairs.length === 0) continue;
    if (!spec.explode) {
      const joined = isList ? list.map(enc).join(",") : pairs.map(([k, v]) => `${enc(k)},${enc(v)}`).join(",");
      pieces.push(op.named ? `${spec.name}=${joined}` : joined);
      continue;
    }
    if (isList) {
      for (const item of list) {
        if (op.named) pieces.push(spec.name + (item === "" ? op.ifemp : "=" + enc(item)));
        else pieces.push(enc(item));
      }
    } else {
      for (const [k, v] of pairs) {
        if (op.named) pieces.push(enc(k) + (v === "" ? op.ifemp : "=" + enc(v)));
        else pieces.push(`${enc(k)}=${enc(v)}`);
      }
    }
  }
  if (pieces.length === 0) return "";
  return op.first + pieces.join(op.sep);
}

/** Expand a URI template with the given variables (RFC 6570 levels 1 to 4). */
export function expand(template: string, vars: TemplateVars): string {
  let out = "";
  for (const part of parseTemplate(template)) {
    out += part.kind === "literal" ? encodeLiteral(part.text) : expandExpression(part, vars);
  }
  return out;
}

/** Names of all variables a template uses, in order of first appearance. */
export function templateVariables(template: string): string[] {
  const seen: string[] = [];
  for (const part of parseTemplate(template)) {
    if (part.kind !== "expression") continue;
    for (const v of part.vars) if (!seen.includes(v.name)) seen.push(v.name);
  }
  return seen;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/**
 * Reverse a template that uses only `{var}` and `{+var}` expressions: given an
 * expanded string, recover the variable values, or null when it doesn't match.
 * Repeated variables must expand to the same value. Ambiguous templates (two
 * variables with no literal between them) resolve greedily from the left.
 */
export function matchTemplate(template: string, uri: string): Record<string, string> | null {
  const names: string[] = [];
  let pattern = "^";
  for (const part of parseTemplate(template)) {
    if (part.kind === "literal") {
      pattern += escapeRegExp(encodeLiteral(part.text));
      continue;
    }
    if ((part.operator !== "" && part.operator !== "+") || part.vars.length !== 1) {
      throw new TemplateError("matchTemplate supports only {var} and {+var}", part.start);
    }
    const spec = part.vars[0];
    if (spec.explode || spec.prefix > 0) throw new TemplateError("matchTemplate does not support modifiers", part.start);
    names.push(spec.name);
    pattern += part.operator === "+" ? "(.*)" : "((?:[A-Za-z0-9\\-._~]|%[0-9A-Fa-f]{2})*)";
  }
  pattern += "$";
  const m = new RegExp(pattern).exec(uri);
  if (!m) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < names.length; i += 1) {
    let value: string;
    try {
      value = decodeURIComponent(m[i + 1]);
    } catch {
      return null;
    }
    if (names[i] in out && out[names[i]] !== value) return null;
    out[names[i]] = value;
  }
  return out;
}
