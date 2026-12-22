/**
 * The fixture runner, used by `node src/cli.ts fixtures test` and the test
 * suite. Reads fixtures/manifest.json and checks every listed file; a file in
 * valid/ or invalid/ that the manifest doesn't list is a failure too, as in
 * the irl-commons fixture convention.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateService, type ValidateMode } from "./validate.ts";

export interface FixtureOutcome {
  readonly file: string;
  readonly ok: boolean;
  readonly detail: string;
}

interface Manifest {
  readonly suites: { readonly [suite: string]: { readonly files: readonly string[] } };
}

export function runFixtures(fixturesDir: string): FixtureOutcome[] {
  const manifest = JSON.parse(readFileSync(join(fixturesDir, "manifest.json"), "utf8")) as Manifest;
  const out: FixtureOutcome[] = [];
  for (const suite of ["valid", "invalid"]) {
    const listed = new Set(manifest.suites[suite]?.files ?? []);
    for (const f of readdirSync(join(fixturesDir, suite)).filter((f) => f.endsWith(".json"))) {
      if (!listed.has(`${suite}/${f}`)) out.push({ file: `${suite}/${f}`, ok: false, detail: "not listed in manifest.json" });
    }
    for (const file of listed) {
      const fx = JSON.parse(readFileSync(join(fixturesDir, file), "utf8"));
      const mode: ValidateMode = fx.mode === "reader" ? "reader" : "producer";
      const r = validateService(fx.service, { mode });
      if (suite === "valid") {
        out.push({
          file,
          ok: r.ok,
          detail: r.ok ? "valid" : `expected valid: ${r.errors[0].path} ${r.errors[0].message}`,
        });
        continue;
      }
      const expected = String(fx.error);
      const schemaErrors = r.errors.filter((e) => e.layer === "schema");
      const pool = fx.layer === "rules" ? r.errors.filter((e) => e.layer === "rules") : r.errors;
      const hit = pool.find((e) => e.message.includes(expected));
      let ok = !r.ok && hit !== undefined;
      let detail = hit ? `rejected: ${hit.message}` : `no error contains ${JSON.stringify(expected)}: ${r.errors.map((e) => e.message).join(" | ") || "document was valid"}`;
      if (ok && fx.layer === "schema" && schemaErrors.length === 0) {
        ok = false;
        detail = "expected the schema layer to reject it, but only the rules layer did";
      }
      if (ok && fx.layer === "rules" && schemaErrors.length > 0) {
        ok = false;
        detail = `expected only the rules layer to reject it, but the schema did too: ${schemaErrors[0].message}`;
      }
      out.push({ file, ok, detail });
    }
  }
  return out;
}
