// Workspace inspection: change detection around a run, and diff collection for reviews.
// Nothing here writes to the repository or its index.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { git } from "./paths.mjs";
import { makeMatcher, effectivePatterns } from "./sensitive.mjs";

export const DIFF_LIMIT = 200 * 1024;
const UNTRACKED_FILE_LIMIT = 100 * 1024;

/** Parse `git status --porcelain=v1 -z` output into [{ code, path }]. */
export function parsePorcelainZ(out) {
  const parts = String(out ?? "").split("\0");
  const entries = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    const code = p.slice(0, 2);
    const path = p.slice(3);
    entries.push({ code, path });
    if (code[0] === "R" || code[0] === "C") i++; // rename/copy: next field is the source path
  }
  return entries;
}

/**
 * Snapshot of everything git reports as changed or untracked, with size and mtime, so
 * a later snapshot reveals edits made during a run. Returns null outside git.
 */
export function snapshot(root) {
  const r = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  if (!r.ok) return null;
  const map = {};
  for (const { code, path } of parsePorcelainZ(r.stdout)) {
    let sig = "missing";
    try { const st = statSync(join(root, path)); sig = `${st.size}:${Math.round(st.mtimeMs)}`; } catch {}
    map[path] = `${code}|${sig}`;
  }
  return map;
}

/** Paths whose status or content signature differs between two snapshots. */
export function diffSnapshots(before, after) {
  if (!before || !after) return null;
  const changed = [];
  for (const p of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[p] !== after[p]) changed.push(p);
  }
  return changed.sort();
}

function looksBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/**
 * Collect the change to review without touching the index.
 *   working tree (default): tracked changes vs HEAD + untracked files' contents
 *   --base <ref>: committed changes from the merge base with <ref> to HEAD
 * Returns { label, diff, files, truncated, skipped }.
 */
export function collectReviewDiff(root, { base = null, sensitiveCfg = {} } = {}) {
  const isSecret = makeMatcher(effectivePatterns(sensitiveCfg));
  const skipped = [];
  let label;
  let diff;
  let files;
  if (base) {
    const mb = git(root, ["merge-base", base, "HEAD"]);
    if (!mb.ok) throw new Error(`Cannot find a merge base between "${base}" and HEAD: ${mb.stderr.trim()}`);
    const range = `${mb.stdout.trim()}..HEAD`;
    label = `branch changes since ${base} (${range.slice(0, 12)}…HEAD)`;
    diff = git(root, ["diff", "--no-color", "--no-ext-diff", range]).stdout;
    files = git(root, ["diff", "--name-only", range]).stdout.split(/\r?\n/).filter(Boolean);
  } else {
    const hasHead = git(root, ["rev-parse", "--verify", "HEAD"]).ok;
    label = "uncommitted changes (staged, unstaged and untracked)";
    diff = hasHead
      ? git(root, ["diff", "--no-color", "--no-ext-diff", "HEAD"]).stdout
      : git(root, ["diff", "--no-color", "--no-ext-diff", "--cached"]).stdout + git(root, ["diff", "--no-color", "--no-ext-diff"]).stdout;
    files = (hasHead ? git(root, ["diff", "--name-only", "HEAD"]) : git(root, ["diff", "--name-only", "--cached"])).stdout.split(/\r?\n/).filter(Boolean);
    const untracked = git(root, ["ls-files", "-z", "--others", "--exclude-standard"]).stdout.split("\0").filter(Boolean);
    for (const rel of untracked) {
      const name = rel.split("/").pop();
      if (isSecret(name)) { skipped.push(`${rel} (secret file)`); continue; }
      let buf;
      try { buf = readFileSync(join(root, rel)); } catch { continue; }
      if (looksBinary(buf)) { skipped.push(`${rel} (binary)`); continue; }
      if (buf.length > UNTRACKED_FILE_LIMIT) { skipped.push(`${rel} (larger than ${UNTRACKED_FILE_LIMIT / 1024} KB)`); continue; }
      const lines = buf.toString("utf8").split(/\r?\n/);
      diff += `\ndiff --git a/${rel} b/${rel}\nnew file (untracked)\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${lines.length} @@\n` +
        lines.map((l) => `+${l}`).join("\n") + "\n";
      files.push(rel);
    }
  }
  let truncated = false;
  if (diff.length > DIFF_LIMIT) {
    diff = diff.slice(0, DIFF_LIMIT) + "\n[... diff truncated; read the files directly for the rest ...]\n";
    truncated = true;
  }
  return { label, diff: diff.trim(), files: [...new Set(files)], truncated, skipped };
}
