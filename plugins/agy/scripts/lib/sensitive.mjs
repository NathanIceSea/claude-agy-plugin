// Secret-file discovery. agy permission rules accept only exact absolute paths (or whole
// directories) — globs and relative paths are rejected by the sandbox and silently
// ignored by agy's file tools — so the workspace is scanned and every hit becomes one
// absolute-path rule.
import { readdirSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { IS_WIN, git } from "./paths.mjs";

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

/** Candidate paths from git: tracked + untracked + ignored (ignored dirs collapsed). */
function gitCandidates(root) {
  const listed = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  const ignored = git(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]);
  if (!listed.ok || !ignored.ok) return null;
  const split = (s) => s.split("\0").filter(Boolean);
  return { files: [...split(listed.stdout), ...split(ignored.stdout).filter((p) => !p.endsWith("/"))],
    dirs: split(ignored.stdout).filter((p) => p.endsWith("/")).map((p) => p.slice(0, -1)) };
}

/** Bounded walk for workspaces that are not git repositories. */
function walkCandidates(root) {
  const files = [];
  const dirs = [];
  let seen = 0;
  const walk = (dir, depth) => {
    if (depth > WALK_MAX_DEPTH || seen > WALK_MAX_ENTRIES) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++seen > WALK_MAX_ENTRIES) return;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        dirs.push(relative(root, full));
        walk(full, depth + 1);
      } else if (e.isFile()) {
        files.push(relative(root, full));
      }
    }
  };
  walk(root, 0);
  return { files, dirs, truncated: seen > WALK_MAX_ENTRIES };
}

/**
 * Find secret files in a workspace. Returns absolute paths:
 * { files: [...], dirs: [...], truncated }.
 */
export function scanSensitive(root, cfg = {}) {
  const match = makeMatcher(effectivePatterns(cfg));
  const secretDir = (name) => SECRET_DIR_NAMES.includes(IS_WIN ? name.toLowerCase() : name);
  const cand = gitCandidates(root) || walkCandidates(root);
  const files = [];
  const dirs = [];
  for (const rel of cand.files) {
    const parts = rel.split(/[\\/]/);
    if (match(parts[parts.length - 1])) files.push(resolve(root, rel));
  }
  for (const rel of cand.dirs) {
    const name = basename(rel);
    if (secretDir(name)) dirs.push(resolve(root, rel));
  }
  return { files: [...new Set(files)].sort(), dirs: [...new Set(dirs)].sort(), truncated: Boolean(cand.truncated) };
}

/** A rule target agy will accept: absolute, and free of glob characters. */
export function isValidRulePath(p) {
  return typeof p === "string" && isAbsolute(p) && !/[*?[\]{}]/.test(p);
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

/**
 * Short, bounded description for the session policy: a few workspace-relative
 * examples plus a count, so the prompt does not grow with the number of files.
 */
export function describeSensitive(scan, root, max = 4) {
  const all = [...scan.dirs.map((d) => d + sep), ...scan.files];
  if (!all.length) return null;
  const shown = all.slice(0, max).map((p) => relative(root, p).split(sep).join("/") || p);
  const more = all.length - shown.length;
  return more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
}
