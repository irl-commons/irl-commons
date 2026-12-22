/**
 * A diagnostic export someone can paste into a bug report: what was chosen,
 * what each format produced and why some didn't, with no secret in it.
 *
 * Redaction by construction: the export is forged a second time with
 * placeholder secrets, so the real key never reaches the export's code path.
 * A final scan for every spelling of the real key and passphrase is a second
 * line of defence; if it ever finds one, the export throws instead of leaking.
 */
import { forgeLinks, FORMATS, type UserConfig } from "./forge.ts";
import { containsKey } from "./secrets.ts";
import { validateService } from "./validate.ts";
import type { ServiceDoc } from "./types.ts";

export const KEY_PLACEHOLDER = "REDACTED-KEY";
export const PASSPHRASE_PLACEHOLDER = "REDACTED-PASSPHRASE";

export interface DiagnosticExport {
  readonly format: "stream-service-diagnostics";
  readonly v: 0;
  readonly service: { readonly id: string; readonly name: string; readonly published_by: string; readonly updated: string };
  readonly validation: { readonly ok: boolean; readonly errors: readonly string[]; readonly warnings: readonly string[] };
  readonly selection: {
    readonly region: string | null;
    readonly host: string;
    readonly ingest: string;
    readonly protocol: string;
    readonly latency_ms: number | null;
    readonly name: string | null;
  };
  readonly secrets: { readonly key: "provided" | "absent"; readonly passphrase: "provided" | "absent" };
  readonly outputs: readonly {
    readonly format: string;
    readonly ok: boolean;
    readonly value?: string;
    readonly reason?: string;
    readonly confidence?: string;
  }[];
  readonly warnings: readonly string[];
}

export class RedactionError extends Error {}

/** Minimum length for the leak scan: shorter secrets match ordinary text by chance. */
const SCAN_MIN = 8;

export function diagnosticExport(doc: ServiceDoc, cfg: UserConfig): DiagnosticExport {
  const safe: UserConfig = {
    ...cfg,
    key: cfg.key !== undefined && cfg.key !== "" ? KEY_PLACEHOLDER : cfg.key,
    passphrase: cfg.passphrase !== undefined && cfg.passphrase !== "" ? PASSPHRASE_PLACEHOLDER : cfg.passphrase,
  };
  const v = validateService(doc);
  const r = forgeLinks(doc, safe);
  const out: DiagnosticExport = {
    format: "stream-service-diagnostics",
    v: 0,
    service: { id: doc.id, name: doc.name, published_by: doc.published_by, updated: doc.updated },
    validation: {
      ok: v.ok,
      errors: v.errors.map((e) => `${e.path || "/"}: ${e.message}`),
      warnings: v.warnings.map((e) => `${e.path || "/"}: ${e.message}`),
    },
    selection: {
      region: r.region?.id ?? null,
      host: r.host,
      ingest: r.ingest.id ?? String(r.ingestIndex),
      protocol: r.ingest.protocol,
      latency_ms: r.latencyMs ?? null,
      name: cfg.name ?? null,
    },
    secrets: { key: safe.key ? "provided" : "absent", passphrase: safe.passphrase ? "provided" : "absent" },
    outputs: FORMATS.map((f) => {
      const o = r.links[f];
      return o.ok ? { format: f, ok: true, value: o.value, confidence: o.confidence } : { format: f, ok: false, reason: o.reason };
    }),
    warnings: [...r.warnings],
  };
  const text = JSON.stringify(out);
  for (const secret of [cfg.key, cfg.passphrase]) {
    if (secret && secret.length >= SCAN_MIN && containsKey(text, secret)) {
      throw new RedactionError("diagnostic export would contain a secret; refusing to produce it");
    }
  }
  return out;
}
