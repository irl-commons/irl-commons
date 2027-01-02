/**
 * Run every check in one go and print a table. Steps whose tool is missing are
 * reported as skipped, never as passed.
 *
 *   node scripts/verify.ts
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

interface Step {
  readonly name: string;
  readonly cmd: string[];
  readonly skip?: string | false;
  readonly env?: Record<string, string>;
}

const has = (bin: string, args = ["--version"]) => spawnSync(bin, args, { encoding: "utf8" }).status === 0;
const python = has("python3", ["-c", "import jsonschema"]);
const bun = has("bun");
const tsc = existsSync(`${ROOT}node_modules/.bin/tsc`);
const testFiles = readdirSync(`${ROOT}tests`).filter((f) => f.endsWith(".test.ts")).sort().map((f) => `tests/${f}`);

const steps: Step[] = [
  { name: "schema matches its generator", cmd: ["node", "scripts/gen-schema.ts", "--check"] },
  { name: "fixtures match their generator", cmd: ["node", "scripts/gen-fixtures.ts", "--check"] },
  { name: "docs/moblin-compat.md matches its generator", cmd: ["node", "scripts/gen-docs.ts", "--check"] },
  { name: "typecheck (tsc --noEmit)", cmd: [`${ROOT}node_modules/.bin/tsc`, "-p", "tsconfig.json"], skip: !tsc && "run npm install for typescript" },
  { name: "unit, property and integration tests", cmd: ["node", "--test", "--test-concurrency=3", ...testFiles] },
  { name: "fixture runner (CLI)", cmd: ["node", "src/cli.ts", "fixtures", "test"] },
  { name: "catalog validates (CLI)", cmd: ["node", "src/cli.ts", "catalog"] },
  { name: "python-jsonschema cross-check", cmd: ["python3", "-I", "tools/crosscheck.py"], skip: !python && "python3 with jsonschema not available", env: { PYTHONDONTWRITEBYTECODE: "1" } },
  { name: "workbench matches a fresh build", cmd: ["bun", "scripts/build-workbench.ts", "--check"], skip: !bun && "bun not on PATH", env: { BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } },
];

const results: { name: string; state: "pass" | "FAIL" | "skip"; note: string; ms: number }[] = [];
for (const step of steps) {
  if (step.skip) {
    results.push({ name: step.name, state: "skip", note: step.skip, ms: 0 });
    continue;
  }
  const startedAt = Date.now();
  const r = spawnSync(step.cmd[0], step.cmd.slice(1), {
    cwd: ROOT,
    encoding: "utf8",
    shell: false,
    env: { ...process.env, ...step.env },
    timeout: 300_000,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const tests = /ℹ tests (\d+)[\s\S]*?ℹ pass (\d+)[\s\S]*?ℹ skipped (\d+)/.exec(out);
  const note = tests ? `${tests[2]}/${tests[1]} pass, ${tests[3]} skipped` : (out.trim().split("\n").filter(Boolean).pop() ?? "").slice(0, 90);
  results.push({ name: step.name, state: r.status === 0 ? "pass" : "FAIL", note, ms: Date.now() - startedAt });
  if (r.status !== 0) process.stderr.write(`\n--- ${step.name} ---\n${out.slice(-4000)}\n`);
}

const w = Math.max(...results.map((r) => r.name.length));
for (const r of results) process.stdout.write(`${r.state.padEnd(4)}  ${r.name.padEnd(w)}  ${r.ms ? `${(r.ms / 1000).toFixed(1)}s`.padStart(6) : "      "}  ${r.note}\n`);
const failed = results.filter((r) => r.state === "FAIL").length;
process.stdout.write(`\n${failed ? `${failed} step(s) FAILED` : "all run steps passed"}; ${results.filter((r) => r.state === "skip").length} skipped\n`);
process.exit(failed ? 1 : 0);
