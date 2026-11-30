// Secret-file discovery. agy permission rules accept only exact absolute paths (or whole
// directories): globs and relative paths are rejected by the sandbox and silently
// ignored by agy's file tools, so the workspace is scanned and every hit becomes one
// absolute-path rule.
import { readdirSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { IS_WIN, canonicalPath, git } from "./paths.mjs";

export const DEFAULT_PATTERNS = [
  ".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx", "id_rsa*", "id_ecdsa*", "id_ed25519*",
];
/** Names that look like secrets but are meant to be shared. */
export const DEFAULT_EXCLUDES = [
  ".env.example", ".env.sample", ".env.template", ".env.dist", ".env.defaults", "*.pub",
];
/** Ignored directories with these names are denied as a whole. */
export const SECRET_DIR_NAMES = ["secrets", ".secrets", "credentials", ".credentials"];

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", ".next", ".nuxt", "target", "vendor",
  ".venv", "venv", "__pycache__", ".cache", ".gradle", ".idea", ".vscode", "coverage",
]);
const WALK_MAX_DEPTH = 6;
const WALK_MAX_ENTRIES = 20000;

function globToRegExp(pattern) {
  const body = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${body}$`, IS_WIN ? "i" : "");
}

/** Resolve the effective pattern lists from plugin config ({ add, remove, exclude }). */
export function effectivePatterns(cfg = {}) {
  const remove = new Set(cfg.remove || []);
  const patterns = [...DEFAULT_PATTERNS.filter((p) => !remove.has(p)), ...(cfg.add || [])];
  const excludes = [...DEFAULT_EXCLUDES, ...(cfg.exclude || [])];
  return { patterns, excludes };
}

export function makeMatcher({ patterns, excludes }) {
  const inc = patterns.map(globToRegExp);
  const exc = excludes.map(globToRegExp);
  return (name) => inc.some((r) => r.test(name)) && !exc.some((r) => r.test(name));
}

/** True when a workspace-relative path is a secret file or sits inside a secret directory. */
export function makePathMatcher(cfg = {}) {
  const matchName = makeMatcher(effectivePatterns(cfg));
  const isSecretDir = (seg) => SECRET_DIR_NAMES.includes(IS_WIN ? seg.toLowerCase() : seg);
  return (relPath) => {
    const parts = String(relPath ?? "").split(/[\\/]/).filter(Boolean);
    if (!parts.length) return false;
    return matchName(parts[parts.length - 1]) || parts.slice(0, -1).some(isSecretDir);
  };
}

function checkScanDeadline(deadline) {
  if (deadline && Date.now() >= deadline) throw new Error("Timed out before finishing secret-file scan.");
}

function scanGitOpts(deadline) {
  if (!deadline) return undefined;
  checkScanDeadline(deadline);
  return { timeout: 30000, deadline };
}

/** Candidate paths from git: tracked + untracked + ignored (ignored dirs collapsed). */
function gitCandidates(root, deadline) {
  const listed = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], scanGitOpts(deadline));
  checkScanDeadline(deadline);
  const ignored = git(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], scanGitOpts(deadline));
  checkScanDeadline(deadline);
  if (!listed.ok || !ignored.ok) return null;
  const split = (s) => s.split("\0").filter(Boolean);
  return { files: [...split(listed.stdout), ...split(ignored.stdout).filter((p) => !p.endsWith("/"))],
    dirs: split(ignored.stdout).filter((p) => p.endsWith("/")).map((p) => p.slice(0, -1)) };
}

/** Bounded walk for workspaces that are not git repositories. */
function walkCandidates(root, deadline = null) {
  checkScanDeadline(deadline);
  const files = [];
  const dirs = [];
  let seen = 0;
  let depthHit = false;
  const walk = (dir, depth) => {
    checkScanDeadline(deadline);
    if (seen > WALK_MAX_ENTRIES) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++seen > WALK_MAX_ENTRIES) return;
      if ((seen & 63) === 0) checkScanDeadline(deadline);
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        dirs.push(relative(root, full));
        if (depth >= WALK_MAX_DEPTH) { depthHit = true; continue; }
        walk(full, depth + 1);
      } else if (e.isFile()) {
        files.push(relative(root, full));
      }
    }
  };
  walk(root, 0);
  return { files, dirs, truncated: seen > WALK_MAX_ENTRIES || depthHit, depthTruncated: depthHit, entryTruncated: seen > WALK_MAX_ENTRIES };
}

/**
 * Find secret files in a workspace. Returns absolute paths and whether a limit cut the
 * scan short: { files, dirs, truncated, depthTruncated, entryTruncated }.
 */
export function scanSensitive(root, cfg = {}, { deadline = null } = {}) {
  root = canonicalPath(root);
  const match = makeMatcher(effectivePatterns(cfg));
  const secretDir = (name) => SECRET_DIR_NAMES.includes(IS_WIN ? name.toLowerCase() : name);
  const fromGit = gitCandidates(root, deadline);
  const cand = fromGit || walkCandidates(root, deadline);
  const files = [];
  const dirs = [];
  let depthTruncated = Boolean(cand.depthTruncated);
  let entryTruncated = Boolean(cand.entryTruncated);
  const consider = (rel) => {
    const parts = rel.split(/[\\/]/).filter(Boolean);
    if (!parts.length) return;
    // If any ancestor directory is a secret directory, block that directory as a whole
    // (covers tracked and untracked files inside e.g. secrets/, not only git-ignored dirs).
    for (let i = 0; i < parts.length - 1; i++) {
      if (secretDir(parts[i])) {
        dirs.push(canonicalPath(resolve(root, ...parts.slice(0, i + 1))));
        return;
      }
    }
    if (match(parts[parts.length - 1])) files.push(canonicalPath(resolve(root, rel)));
  };
  for (const rel of cand.files) consider(rel);
  for (const rel of cand.dirs) {
    const parts = rel.split(/[\\/]/).filter(Boolean);
    const name = basename(rel);
    const secretIdx = parts.findIndex((seg) => secretDir(seg));
    if (secretIdx >= 0) { dirs.push(canonicalPath(resolve(root, ...parts.slice(0, secretIdx + 1)))); continue; }
    // git collapses ignored directories into one entry; look inside the ones that are not
    // dependency or build output (a bounded walk), so e.g. local/.env is still found.
    if (fromGit && !SKIP_DIRS.has(name)) {
      const inner = walkCandidates(resolve(root, rel), deadline);
      depthTruncated = depthTruncated || inner.depthTruncated;
      entryTruncated = entryTruncated || inner.entryTruncated;
      for (const f of inner.files) consider(join(rel, f));
      for (const d of inner.dirs) if (secretDir(basename(d))) dirs.push(canonicalPath(resolve(root, rel, d)));
    }
  }
  return {
    files: [...new Set(files)].sort(),
    dirs: [...new Set(dirs)].sort(),
    truncated: depthTruncated || entryTruncated,
    depthTruncated,
    entryTruncated,
  };
}

/** The patterns as one short phrase for the session policy (independent of the repo). */
export function patternsText(cfg = {}) {
  const { patterns } = effectivePatterns(cfg);
  const dirs = SECRET_DIR_NAMES.map((d) => `${d}/`);
  return [...patterns, ...dirs].join(", ");
}

/** A rule target agy will accept: absolute, and free of glob or CR/LF/NUL characters. */
export function isValidRulePath(p) {
  return typeof p === "string" && isAbsolute(p) && !/[*?[\]{}\r\n\0]/.test(p);
}

/** Describe why one or more paths failed isValidRulePath(). */
export function invalidRulePathReason(paths) {
  let hasGlob = false;
  let hasCrLfNul = false;
  for (const p of paths) {
    const s = String(p ?? "");
    if (/[*?[\]{}]/.test(s)) hasGlob = true;
    if (/[\r\n\0]/.test(s)) hasCrLfNul = true;
  }
  const parts = [];
  if (hasGlob) parts.push("glob characters");
  if (hasCrLfNul) parts.push("CR/LF/NUL characters");
  return parts.length ? parts.join(" or ") : "unsupported or non-absolute paths";
}

/** Turn scan results into deny rules, dropping (and reporting) anything agy would reject. */
export function sensitiveRules(scan) {
  const rules = [];
  const skipped = [];
  for (const p of [...scan.dirs, ...scan.files]) {
    if (isValidRulePath(p)) rules.push(`read_file(${p})`);
    else skipped.push(p);
  }
  return { rules, skipped };
}
