// Workspace inspection: change detection around a run, the scope of a review, and, for
// machines without agy's sandbox only, a bounded diff collected by the plugin itself.
// Nothing here writes to the repository or its index (git runs with --no-optional-locks).
import { closeSync, lstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { git, gitOrThrow } from "./paths.mjs";

export const DIFF_LIMIT = 200 * 1024;
const UNTRACKED_FILE_LIMIT = 100 * 1024;

/** Parse `git status --porcelain=v1 -z` output into [{ code, path, from? }]. */
export function parsePorcelainZ(out) {
  const parts = String(out ?? "").split("\0");
  const entries = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    const code = p.slice(0, 2);
    const path = p.slice(3);
    let from = null;
    if (/[RC]/.test(code)) {
      from = parts[i + 1] || null;
      i++; // rename/copy: the next field is the source path
    }
    entries.push(from ? { code, path, from } : { code, path });
  }
  return entries;
}

/** True when either side of a changed entry (or rename/copy source) matches a secret path. */
export function isSecretEntry(entry, isSecret) {
  return Boolean(entry && (isSecret(entry.path) || (entry.from && isSecret(entry.from))));
}

function budgetOpts(deadline) {
  if (!deadline) return undefined;
  const left = deadline - Date.now();
  if (left <= 0) throw new Error("Timed out before finishing git inspection.");
  return { timeout: 30000, deadline };
}

/**
 * Snapshot of everything git reports as changed or untracked, with size and mtime, so
 * a later snapshot reveals edits made during a run. Returns null when it cannot be taken.
 */
export function snapshot(root, { timeout } = {}) {
  const r = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], timeout ? { timeout } : undefined);
  if (!r.ok) return null;
  const map = {};
  for (const { code, path } of parsePorcelainZ(r.stdout)) {
    let sig = "missing";
    try { const st = lstatSync(join(root, path)); sig = `${st.size}:${Math.round(st.mtimeMs)}`; } catch {}
    map[path] = `${code}|${sig}`;
  }
  return map;
}

/** Paths whose status or content signature differs between two snapshots; null if unknown. */
export function diffSnapshots(before, after) {
  if (!before || !after) return null;
  const changed = [];
  for (const p of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[p] !== after[p]) changed.push(p);
  }
  return changed.sort();
}

/**
 * What a review covers, without any file contents:
 *   default      uncommitted work: staged, unstaged and untracked files
 *   base <ref>   committed changes from the merge base with <ref> to HEAD
 * Returns { label, files: [{ status, path }], range } (range only for --base).
 */
export function changeSummary(root, { base = null, deadline = null } = {}) {
  if (base) {
    const mb = git(root, ["merge-base", base, "HEAD"], budgetOpts(deadline));
    if (!mb.ok) throw new Error(`Cannot find a merge base between "${base}" and HEAD: ${mb.stderr.trim().split("\n")[0]}`);
    const range = `${mb.stdout.trim()}..HEAD`;
    const out = gitOrThrow(root, ["diff", "--name-status", "-z", "-M", range], budgetOpts(deadline));
    const parts = out.split("\0");
    const files = [];
    for (let i = 0; i < parts.length; ) {
      const status = parts[i++];
      if (!status) continue;
      if (/^[RC]/.test(status)) {
        const from = parts[i++];
        const path = parts[i++];
        if (path) files.push({ status, path, from });
      } else {
        const path = parts[i++];
        if (path) files.push({ status, path });
      }
    }
    return { label: `committed changes since ${base} (${range.slice(0, 12)}…HEAD)`, files, range };
  }
  const out = gitOrThrow(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], budgetOpts(deadline));
  const files = parsePorcelainZ(out).map(({ code, path, from }) => (from ? { status: code.trim() || code, path, from } : { status: code.trim() || code, path }));
  return { label: "uncommitted changes (staged, unstaged and untracked)", files, range: null };
}

function readBounded(full, limit) {
  const fd = openSync(full, "r");
  try {
    const buf = Buffer.alloc(limit);
    const n = readSync(fd, buf, 0, limit, 0);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

function looksBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/**
 * Diff collected by the plugin, for runs where agy cannot run git itself (no sandbox).
 * Secret paths (including either side of a rename/copy) are omitted by count; untracked
 * files are read only when they are regular files (not symlinks) within the size limit;
 * collection stops once the total cap is reached or the deadline expires; git failures throw.
 * Returns { diff, truncated, skipped, omittedSecrets }.
 */
export function collectReviewDiff(root, summary, { isSecret = () => false, deadline = null } = {}) {
  const skipped = [];
  const keep = [];
  const omittedPaths = new Set();
  let omittedSecrets = 0;
  for (const f of summary.files) {
    if (isSecretEntry(f, isSecret)) {
      omittedSecrets++;
      if (f.path) omittedPaths.add(f.path);
      if (f.from) omittedPaths.add(f.from);
      continue;
    }
    keep.push(f);
  }
  const omittedList = [...omittedPaths];
  const pathspecsFor = (chunk) => {
    const specs = chunk.map((p) => `:(literal)${p}`);
    for (const s of omittedList) {
      if (chunk.some((p) => s === p || s.startsWith(`${p}/`))) specs.push(`:(exclude,literal)${s}`);
    }
    return specs;
  };
  const flags = ["--no-color", "--no-ext-diff", "--no-textconv"];
  let diff = "";
  let truncated = false;
  const add = (text) => {
    if (truncated || !text) return;
    if (diff.length + text.length > DIFF_LIMIT) {
      diff += text.slice(0, Math.max(0, DIFF_LIMIT - diff.length)) + "\n[... diff truncated; read the files directly for the rest ...]\n";
      truncated = true;
    } else diff += text;
  };
  const chunks = (paths) => { const out = []; for (let i = 0; i < paths.length; i += 100) out.push(paths.slice(i, i + 100)); return out; };
  if (summary.range) {
    for (const c of chunks(keep.map((f) => f.path))) {
      if (truncated) break;
      add(gitOrThrow(root, ["diff", ...flags, summary.range, "--", ...pathspecsFor(c)], budgetOpts(deadline)));
    }
    return { diff: diff.trim(), truncated, skipped, omittedSecrets };
  }
  const tracked = keep.filter((f) => f.status !== "??").map((f) => f.path);
  for (const c of chunks(tracked)) {
    if (truncated) break;
    const specs = pathspecsFor(c);
    add(gitOrThrow(root, ["diff", ...flags, "--cached", "--", ...specs], budgetOpts(deadline)).replace(/^(?=diff --git)/gm, "# staged\n"));
    if (truncated) break;
    add(gitOrThrow(root, ["diff", ...flags, "--", ...specs], budgetOpts(deadline)).replace(/^(?=diff --git)/gm, "# unstaged\n"));
  }
  for (const f of keep.filter((x) => x.status === "??")) {
    if (truncated) break;
    if (deadline && Date.now() >= deadline) throw new Error("Timed out before finishing git inspection.");
    const full = join(root, f.path);
    let st;
    try { st = lstatSync(full); } catch { continue; }
    if (!st.isFile()) { skipped.push(`${f.path} (${st.isSymbolicLink() ? "symlink" : "not a regular file"})`); continue; }
    if (st.size > UNTRACKED_FILE_LIMIT) { skipped.push(`${f.path} (larger than ${UNTRACKED_FILE_LIMIT / 1024} KB)`); continue; }
    const buf = readBounded(full, UNTRACKED_FILE_LIMIT);
    if (looksBinary(buf)) { skipped.push(`${f.path} (binary)`); continue; }
    const lines = buf.toString("utf8").split(/\r?\n/);
    add(`\n# untracked\ndiff --git a/${f.path} b/${f.path}\nnew file\n--- /dev/null\n+++ b/${f.path}\n@@ -0,0 +1,${lines.length} @@\n` +
      lines.map((l) => `+${l}`).join("\n") + "\n");
  }
  return { diff: diff.trim(), truncated, skipped, omittedSecrets };
}
