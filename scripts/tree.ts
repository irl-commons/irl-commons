// The files the private-reference scan reads: everything git tracks or would add, and nothing it ignores,
// so a contributor's own excluded notes don't fail the check. Outside a git checkout, every file on disk.
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";

const SKIP = new Set([".git", "node_modules", "__pycache__", ".catalogue-watch"]);

function git(root: string, ...args: string[]): string | null {
  try {
    const run = Bun.spawnSync(["git", "-C", root, ...args], {stdout: "pipe", stderr: "ignore"});
    return run.success ? run.stdout.toString() : null;
  } catch { return null; } // no git on this machine
}

function walk(root: string, dir = ""): string[] {
  return readdirSync(join(root, dir), {withFileTypes: true}).flatMap((entry) => {
    if (SKIP.has(entry.name)) return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(root, path) : [path];
  });
}

/** Paths relative to root. A copy that sits inside another repository counts as outside a checkout. */
export function treeFiles(root: string): string[] {
  const top = git(root, "rev-parse", "--show-toplevel")?.replace(/\n$/, "");
  if (!top || realpathSync(top) !== realpathSync(root)) return walk(root);
  const listed = git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
  if (listed === null) return walk(root);
  // A tracked file deleted on disk is still listed.
  return [...new Set(listed.split("\0"))].filter((path) => path && existsSync(join(root, path)));
}
