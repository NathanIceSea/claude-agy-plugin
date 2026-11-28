import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { collectReviewDiff, diffSnapshots, parsePorcelainZ, snapshot } from "../plugins/agy/scripts/lib/workspace.mjs";
import { gitSync, makeRepo, writeFiles } from "./helpers.mjs";

test("parsePorcelainZ handles renames", () => {
  const out = " M a.js\0R  new.js\0old.js\0?? b.txt\0";
  assert.deepEqual(parsePorcelainZ(out), [{ code: " M", path: "a.js" }, { code: "R ", path: "new.js" }, { code: "??", path: "b.txt" }]);
});

test("snapshots reveal files changed in between", () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const before = snapshot(repo);
  writeFileSync(join(repo, "a.js"), "2\n");
  writeFileSync(join(repo, "new.txt"), "n\n");
  assert.deepEqual(diffSnapshots(before, snapshot(repo)), ["a.js", "new.txt"]);
  assert.deepEqual(diffSnapshots(snapshot(repo), snapshot(repo)), []);
  assert.equal(diffSnapshots(null, {}), null, "no comparison outside git");
});

test("working-tree review diff: tracked + untracked, index untouched, secrets and binaries skipped", () => {
  const repo = makeRepo({ "calc.js": "export const add = (a, b) => a - b;\n", ".gitignore": "ignored.txt\n" });
  writeFiles(repo, { "calc.js": "export const add = (a, b) => a + b;\n", "new.js": "console.log(1);\n", ".env.local": "SECRET=1\n", "ignored.txt": "x" });
  writeFileSync(join(repo, "blob.bin"), Buffer.from([0, 1, 2, 3]));
  const indexBefore = gitSync(repo, "diff", "--cached", "--name-only");
  const statusBefore = gitSync(repo, "status", "--porcelain");
  const r = collectReviewDiff(repo);
  assert.equal(gitSync(repo, "diff", "--cached", "--name-only"), indexBefore, "the index is not modified");
  assert.equal(gitSync(repo, "status", "--porcelain"), statusBefore);
  assert.match(r.diff, /\+export const add = \(a, b\) => a \+ b;/);
  assert.match(r.diff, /new file \(untracked\)[\s\S]*\+console\.log\(1\);/);
  assert.doesNotMatch(r.diff, /SECRET=1/);
  assert.doesNotMatch(r.diff, /ignored\.txt/);
  assert.deepEqual(r.files.sort(), ["calc.js", "new.js"]);
  assert.ok(r.skipped.some((s) => s.startsWith(".env.local")));
  assert.ok(r.skipped.some((s) => s.startsWith("blob.bin")));
});

test("branch review diff with --base", () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const main = gitSync(repo, "rev-parse", "--abbrev-ref", "HEAD").trim();
  gitSync(repo, "switch", "-q", "-c", "feature");
  writeFileSync(join(repo, "a.js"), "2\n");
  gitSync(repo, "commit", "-qam", "change");
  writeFileSync(join(repo, "a.js"), "3\n"); // uncommitted: not part of a branch review
  const r = collectReviewDiff(repo, { base: main });
  assert.match(r.diff, /\+2/);
  assert.doesNotMatch(r.diff, /\+3/);
  assert.deepEqual(r.files, ["a.js"]);
  assert.throws(() => collectReviewDiff(repo, { base: "no-such-ref" }), /merge base/);
});

test("empty change gives an empty diff", () => {
  const repo = makeRepo({ "a.js": "1\n" });
  assert.equal(collectReviewDiff(repo).diff, "");
});
