/**
 * A small JSON Schema 2020-12 validator: the keywords the stream-service schema
 * uses, local `#/...` references only, and no network. Unknown keywords are a
 * compile error, so the schema can't silently rely on something this validator
 * ignores. Error wording follows python-jsonschema, so fixtures carry the same
 * `error` substrings in both implementations.
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Schema = boolean | { readonly [keyword: string]: unknown };

export interface SchemaError {
  /** JSON Pointer into the instance. */
  readonly path: string;
  /** JSON Pointer into the schema. */
  readonly schemaPath: string;
  readonly keyword: string;
  readonly message: string;
}

export class SchemaCompileError extends Error {}

const ANNOTATIONS = new Set([
  "$schema", "$id", "$comment", "title", "description", "default", "examples",
  "deprecated", "readOnly", "writeOnly", "$defs",
]);

const ASSERTIONS = new Set([
  "$ref", "type", "const", "enum",
  "properties", "patternProperties", "additionalProperties", "required", "propertyNames",
  "minProperties", "maxProperties", "dependentRequired",
  "items", "prefixItems", "minItems", "maxItems", "uniqueItems", "contains",
  "minLength", "maxLength", "pattern", "format",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
  "allOf", "anyOf", "oneOf", "not", "if", "then", "else",
]);

const SUPPORTED_FORMATS = new Set(["date", "date-time"]);

/** python-style repr, so messages read like python-jsonschema's. */
export function pyRepr(value: unknown): string {
  if (value === null) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "string") {
    const q = value.includes("'") && !value.includes('"') ? '"' : "'";
    const body = value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(new RegExp(q, "g"), "\\" + q);
    return q + body + q;
  }
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(value);
  if (Array.isArray(value)) return "[" + value.map(pyRepr).join(", ") + "]";
  if (typeof value === "object") {
    return "{" + Object.entries(value as object).map(([k, v]) => `${pyRepr(k)}: ${pyRepr(v)}`).join(", ") + "}";
  }
  return String(value);
}

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}

function matchesType(v: unknown, t: string): boolean {
  const actual = typeOf(v);
  if (t === "number") return actual === "number" || actual === "integer";
  return actual === t;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => deepEqual(x, b[i]));
  }
  if (typeof a === "object") {
    if (Array.isArray(b)) return false;
    const ka = Object.keys(a as object);
    const kb = Object.keys(b as object);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

function escapePointer(s: string): string {
  return s.replace(/~/g, "~0").replace(/\//g, "~1");
}

function isValidDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1) return false;
  const days = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return d <= days[mo - 1];
}

function isValidDateTime(s: string): boolean {
  const m = /^(\d{4}-\d{2}-\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-](\d{2}):(\d{2}))$/.exec(s);
  if (!m || !isValidDate(m[1])) return false;
  const [h, mi, se] = [Number(m[2]), Number(m[3]), Number(m[4])];
  if (h > 23 || mi > 59 || se > 60) return false;
  if (m[7] !== undefined && (Number(m[7]) > 23 || Number(m[8]) > 59)) return false;
  return true;
}

function checkFormat(format: string, v: string): boolean {
  if (format === "date") return isValidDate(v);
  if (format === "date-time") return isValidDateTime(v);
  return true;
}

export class Validator {
  private readonly root: Schema;
  private readonly regexCache = new Map<string, RegExp>();

  constructor(schema: Schema) {
    this.root = schema;
    this.compileCheck(schema, "#");
  }

  /** Walk the schema once: unknown keywords, bad regexes and dangling $refs fail early. */
  private compileCheck(schema: unknown, at: string): void {
    if (typeof schema === "boolean") return;
    if (typeof schema !== "object" || schema === null || Array.isArray(schema)) {
      throw new SchemaCompileError(`${at}: a schema must be an object or boolean`);
    }
    const s = schema as Record<string, unknown>;
    for (const [kw, val] of Object.entries(s)) {
      if (!ANNOTATIONS.has(kw) && !ASSERTIONS.has(kw)) throw new SchemaCompileError(`${at}: unsupported keyword '${kw}'`);
      const here = `${at}/${escapePointer(kw)}`;
      switch (kw) {
        case "$defs":
        case "properties":
        case "patternProperties":
          for (const [k, sub] of Object.entries(val as object)) {
            if (kw === "patternProperties") this.regex(k);
            this.compileCheck(sub, `${here}/${escapePointer(k)}`);
          }
          break;
        case "additionalProperties":
        case "propertyNames":
        case "items":
        case "contains":
        case "not":
        case "if":
        case "then":
        case "else":
          this.compileCheck(val, here);
          break;
        case "allOf":
        case "anyOf":
        case "oneOf":
        case "prefixItems":
          (val as unknown[]).forEach((sub, i) => this.compileCheck(sub, `${here}/${i}`));
          break;
        case "pattern":
          this.regex(val as string);
          break;
        case "format":
          if (!SUPPORTED_FORMATS.has(val as string)) throw new SchemaCompileError(`${here}: unsupported format '${String(val)}'`);
          break;
        case "$ref":
          this.resolve(val as string);
          break;
        default:
          break;
      }
    }
  }

  private regex(source: string): RegExp {
    let re = this.regexCache.get(source);
    if (!re) {
      re = new RegExp(source, "u");
      this.regexCache.set(source, re);
    }
    return re;
  }

  private resolve(ref: string): Schema {
    if (!ref.startsWith("#")) throw new SchemaCompileError(`only local references are supported: '${ref}'`);
    let node: unknown = this.root;
    for (const raw of ref.slice(1).split("/").slice(1)) {
      const key = decodeURIComponent(raw).replace(/~1/g, "/").replace(/~0/g, "~");
      if (node === null || typeof node !== "object" || !Object.prototype.hasOwnProperty.call(node, key)) {
        throw new SchemaCompileError(`unresolvable reference '${ref}'`);
      }
      node = (node as Record<string, unknown>)[key];
    }
    return node as Schema;
  }

  validate(instance: unknown): SchemaError[] {
    const errors: SchemaError[] = [];
    this.visit(this.root, instance, "", "#", errors);
    return errors;
  }

  isValid(instance: unknown, schema: Schema = this.root): boolean {
    const errors: SchemaError[] = [];
    this.visit(schema, instance, "", "#", errors);
    return errors.length === 0;
  }

  private visit(schema: Schema, v: unknown, path: string, sp: string, errors: SchemaError[]): void {
    const err = (keyword: string, message: string, at: string = path) =>
      errors.push({ path: at, schemaPath: `${sp}/${keyword}`, keyword, message });
    if (schema === true) return;
    if (schema === false) {
      err("false", `False schema does not allow ${pyRepr(v)}`);
      return;
    }
    const s = schema as Record<string, unknown>;

    if (typeof s.$ref === "string") this.visit(this.resolve(s.$ref), v, path, `${sp}/$ref`, errors);

    if (s.type !== undefined) {
      const types = Array.isArray(s.type) ? (s.type as string[]) : [s.type as string];
      if (!types.some((t) => matchesType(v, t))) {
        err("type", `${pyRepr(v)} is not of type ${types.map((t) => pyRepr(t)).join(", ")}`);
        return; // later keywords would only repeat the same problem
      }
    }
    if ("const" in s && !deepEqual(v, s.const)) err("const", `${pyRepr(s.const)} was expected`);
    if (Array.isArray(s.enum) && !s.enum.some((e) => deepEqual(e, v))) err("enum", `${pyRepr(v)} is not one of ${pyRepr(s.enum)}`);

    if (typeof v === "string") {
      const len = Array.from(v).length;
      if (typeof s.minLength === "number" && len < s.minLength) {
        err("minLength", s.minLength === 1 ? `${pyRepr(v)} should be non-empty` : `${pyRepr(v)} is too short`);
      }
      if (typeof s.maxLength === "number" && len > s.maxLength) err("maxLength", `${pyRepr(v)} is too long`);
      if (typeof s.pattern === "string" && !this.regex(s.pattern).test(v)) {
        err("pattern", `${pyRepr(v)} does not match ${pyRepr(s.pattern)}`);
      }
      if (typeof s.format === "string" && !checkFormat(s.format, v)) err("format", `${pyRepr(v)} is not a ${pyRepr(s.format)}`);
    }

    if (typeof v === "number") {
      if (typeof s.minimum === "number" && v < s.minimum) err("minimum", `${pyRepr(v)} is less than the minimum of ${s.minimum}`);
      if (typeof s.maximum === "number" && v > s.maximum) err("maximum", `${pyRepr(v)} is greater than the maximum of ${s.maximum}`);
      if (typeof s.exclusiveMinimum === "number" && v <= s.exclusiveMinimum) {
        err("exclusiveMinimum", `${pyRepr(v)} is less than or equal to the minimum of ${s.exclusiveMinimum}`);
      }
      if (typeof s.exclusiveMaximum === "number" && v >= s.exclusiveMaximum) {
        err("exclusiveMaximum", `${pyRepr(v)} is greater than or equal to the maximum of ${s.exclusiveMaximum}`);
      }
      if (typeof s.multipleOf === "number" && !Number.isInteger(v / s.multipleOf)) {
        err("multipleOf", `${pyRepr(v)} is not a multiple of ${s.multipleOf}`);
      }
    }

    if (Array.isArray(v)) {
      if (typeof s.minItems === "number" && v.length < s.minItems) {
        err("minItems", s.minItems === 1 ? `${pyRepr(v)} should be non-empty` : `${pyRepr(v)} is too short`);
      }
      if (typeof s.maxItems === "number" && v.length > s.maxItems) err("maxItems", `${pyRepr(v)} is too long`);
      if (s.uniqueItems === true) {
        for (let i = 0; i < v.length; i += 1) {
          if (v.slice(i + 1).some((w) => deepEqual(v[i], w))) {
            err("uniqueItems", `${pyRepr(v)} has non-unique elements`);
            break;
          }
        }
      }
      const prefix = Array.isArray(s.prefixItems) ? (s.prefixItems as Schema[]) : [];
      prefix.forEach((sub, i) => {
        if (i < v.length) this.visit(sub, v[i], `${path}/${i}`, `${sp}/prefixItems/${i}`, errors);
      });
      if (s.items !== undefined) {
        for (let i = prefix.length; i < v.length; i += 1) this.visit(s.items as Schema, v[i], `${path}/${i}`, `${sp}/items`, errors);
      }
      if (s.contains !== undefined && !v.some((item) => this.isValid(item, s.contains as Schema))) {
        err("contains", `${pyRepr(v)} does not contain items matching the given schema`);
      }
    }

    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      const obj = v as Record<string, unknown>;
      const keys = Object.keys(obj);
      if (Array.isArray(s.required)) {
        for (const r of s.required as string[]) if (!Object.prototype.hasOwnProperty.call(obj, r)) err("required", `${pyRepr(r)} is a required property`);
      }
      if (typeof s.minProperties === "number" && keys.length < s.minProperties) {
        err("minProperties", `${pyRepr(v)} does not have enough properties`);
      }
      if (typeof s.maxProperties === "number" && keys.length > s.maxProperties) {
        err("maxProperties", `${pyRepr(v)} has too many properties`);
      }
      if (s.dependentRequired && typeof s.dependentRequired === "object") {
        for (const [k, deps] of Object.entries(s.dependentRequired as Record<string, string[]>)) {
          if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
          for (const d of deps) if (!Object.prototype.hasOwnProperty.call(obj, d)) err("dependentRequired", `${pyRepr(d)} is a dependency of ${pyRepr(k)}`);
        }
      }
      const props = (s.properties ?? {}) as Record<string, Schema>;
      const patterns = (s.patternProperties ?? {}) as Record<string, Schema>;
      const extras: string[] = [];
      for (const k of keys) {
        let matched = false;
        if (Object.prototype.hasOwnProperty.call(props, k)) {
          matched = true;
          this.visit(props[k], obj[k], `${path}/${escapePointer(k)}`, `${sp}/properties/${escapePointer(k)}`, errors);
        }
        for (const [pat, sub] of Object.entries(patterns)) {
          if (this.regex(pat).test(k)) {
            matched = true;
            this.visit(sub, obj[k], `${path}/${escapePointer(k)}`, `${sp}/patternProperties/${escapePointer(pat)}`, errors);
          }
        }
        if (!matched) extras.push(k);
      }
      if (s.additionalProperties !== undefined && extras.length > 0) {
        if (s.additionalProperties === false) {
          if (Object.keys(patterns).length > 0) {
            const regexes = Object.keys(patterns).map(pyRepr).join(", ");
            for (const k of extras) {
              err("additionalProperties", `${pyRepr(k)} does not match any of the regexes: ${regexes}`, `${path}/${escapePointer(k)}`);
            }
          } else {
            const list = extras.map(pyRepr).join(", ");
            err("additionalProperties", `Additional properties are not allowed (${list} ${extras.length === 1 ? "was" : "were"} unexpected)`);
          }
        } else {
          for (const k of extras) {
            this.visit(s.additionalProperties as Schema, obj[k], `${path}/${escapePointer(k)}`, `${sp}/additionalProperties`, errors);
          }
        }
      }
      if (s.propertyNames !== undefined) {
        for (const k of keys) {
          const sub: SchemaError[] = [];
          this.visit(s.propertyNames as Schema, k, `${path}/${escapePointer(k)}`, `${sp}/propertyNames`, sub);
          for (const e of sub) errors.push({ ...e, keyword: "propertyNames", message: `property name ${e.message}` });
        }
      }
    }

    if (Array.isArray(s.allOf)) {
      (s.allOf as Schema[]).forEach((sub, i) => this.visit(sub, v, path, `${sp}/allOf/${i}`, errors));
    }
    if (Array.isArray(s.anyOf)) {
      const branches = s.anyOf as Schema[];
      if (!branches.some((sub) => this.isValid(v, sub))) err("anyOf", `${pyRepr(v)} is not valid under any of the given schemas`);
    }
    if (Array.isArray(s.oneOf)) {
      const n = (s.oneOf as Schema[]).filter((sub) => this.isValid(v, sub)).length;
      if (n === 0) err("oneOf", `${pyRepr(v)} is not valid under any of the given schemas`);
      else if (n > 1) err("oneOf", `${pyRepr(v)} is valid under each of more than one of the given schemas`);
    }
    if (s.not !== undefined && this.isValid(v, s.not as Schema)) {
      err("not", `${pyRepr(v)} should not be valid under ${pyRepr(s.not)}`);
    }
    if (s.if !== undefined) {
      if (this.isValid(v, s.if as Schema)) {
        if (s.then !== undefined) this.visit(s.then as Schema, v, path, `${sp}/then`, errors);
      } else if (s.else !== undefined) {
        this.visit(s.else as Schema, v, path, `${sp}/else`, errors);
      }
    }
  }
}
