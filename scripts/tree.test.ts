import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { treeFiles } from "./tree.ts";

const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, {recursive: true, force: true})));

function folder(files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "tree-"));
  made.push(root);
  for (const file of files) { mkdirSync(dirname(join(root, file)), {recursive: true}); writeFileSync(join(root, file), "x"); }
  return root;
}
const git = (root: string, ...args: string[]) => {
  const run = Bun.spawnSync(["git", "-C", root, ...args]);
  if (!run.success) throw new Error(run.stderr.toString());
};

test("in a checkout: tracked and new files are scanned, ignored and deleted ones aren't", () => {
  const root = folder(["tracked.md", "gone.md", "sub/new file.md", "private.md", "listed.md"]);
  git(root, "init", "-q");
  writeFileSync(join(root, ".git/info/exclude"), "/private.md\n");
  writeFileSync(join(root, ".gitignore"), "listed.md\n");
  git(root, "add", "tracked.md", "gone.md", ".gitignore");
  rmSync(join(root, "gone.md"));
  expect(treeFiles(root).sort()).toEqual([".gitignore", "sub/new file.md", "tracked.md"]);
});
test("a file that is tracked stays scanned even if an ignore rule matches it", () => {
  const root = folder(["private.md"]);
  git(root, "init", "-q");
  git(root, "add", "private.md");
  writeFileSync(join(root, ".git/info/exclude"), "/private.md\n");
  expect(treeFiles(root)).toEqual(["private.md"]);
});
test("a plain copy is scanned in full, also inside another repository's ignored folder", () => {
  const plain = folder(["a.md", "sub/b.md", "node_modules/c.md"]);
  expect(treeFiles(plain).sort()).toEqual(["a.md", "sub/b.md"]);
  const outer = folder(["copy/a.md"]);
  git(outer, "init", "-q");
  writeFileSync(join(outer, ".gitignore"), "copy/\n");
  expect(treeFiles(join(outer, "copy"))).toEqual(["a.md"]);
});
