/**
 * Build dist/link-forge.html: one self-contained file with the bundled app,
 * its stylesheet and a Content-Security-Policy that allows exactly that one
 * script and that one style element (by SHA-256) and nothing else: no network,
 * no external resources, no inline style attributes.
 *
 *   bun scripts/build-workbench.ts           write dist/link-forge.html
 *   bun scripts/build-workbench.ts --check   exit 1 if dist/ is out of date
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

declare const Bun: {
  build(opts: Record<string, unknown>): Promise<{ success: boolean; logs: unknown[]; outputs: { text(): Promise<string> }[] }>;
};

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const OUT = join(ROOT, "dist", "link-forge.html");

const sha256 = (s: string) => `'sha256-${createHash("sha256").update(s, "utf8").digest("base64")}'`;

export function csp(script: string, style: string): string {
  return [
    "default-src 'none'",
    `script-src ${sha256(script)}`,
    `style-src ${sha256(style)}`,
    "img-src data:",
    "connect-src 'none'",
    "font-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/** Light CSS minification: comments and line breaks out, nothing clever. */
function minifyCss(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join("")
    .trim();
}

async function bundle(): Promise<string> {
  const r = await Bun.build({
    entrypoints: [join(ROOT, "src/web/app.ts")],
    target: "browser",
    format: "iife",
    minify: { whitespace: true, syntax: true, identifiers: false },
    sourcemap: "none",
  });
  if (!r.success) throw new Error(`bundle failed: ${JSON.stringify(r.logs)}`);
  return (await r.outputs[0].text()).trim();
}

export async function build(): Promise<string> {
  const template = readFileSync(join(ROOT, "src/web/index.html"), "utf8");
  const style = minifyCss(readFileSync(join(ROOT, "src/web/style.css"), "utf8"));
  const script = await bundle();
  // The HTML tokenizer ends a script at "</script" and treats "<!--" specially;
  // neither may appear inside the inline bundle.
  if (/<\/script|<!--/i.test(script)) throw new Error("bundle contains </script or <!--; refusing to inline it");
  if (/<\/style/i.test(style)) throw new Error("stylesheet contains </style");
  const parts = template.split(/__CSP__|__CSS__|__JS__/);
  if (parts.length !== 4) throw new Error("template must contain __CSP__, __CSS__ and __JS__ once each, in that order");
  return parts[0] + csp(script, style) + parts[1] + style + parts[2] + script + parts[3];
}

if (import.meta.main) {
  const html = await build();
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(OUT, "utf8");
    } catch {
      current = "";
    }
    if (current !== html) {
      process.stderr.write("dist/link-forge.html is out of date: run `bun scripts/build-workbench.ts`\n");
      process.exit(1);
    }
    process.stdout.write(`dist/link-forge.html is up to date (${html.length} bytes)\n`);
  } else {
    mkdirSync(join(ROOT, "dist"), { recursive: true });
    writeFileSync(OUT, html);
    process.stdout.write(`wrote dist/link-forge.html (${(html.length / 1024).toFixed(1)} KiB)\n`);
  }
}
