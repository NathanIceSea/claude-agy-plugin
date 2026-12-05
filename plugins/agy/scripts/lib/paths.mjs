// Locations: the plugin's data directory, the workspace root, and per-workspace keys.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, posix, relative, resolve, isAbsolute, win32 } from "node:path";

export const IS_WIN = process.platform === "win32";

/**
 * Canonical on-disk path. On Windows, resolves drive letter and directory/file casing
 * via realpathSync.native (walking up to the nearest existing ancestor if the leaf does
 * not exist yet) so cwd and read_file/write_file rules match agy's internal path casing.
 */
export function canonicalPath(p) {
  const abs = resolve(p);
  if (!IS_WIN) return abs;
  try {
    return realpathSync.native(abs);
  } catch {
    const parent = dirname(abs);
    if (parent !== abs) return join(canonicalPath(parent), basename(abs));
    return abs.replace(/^[a-z]:/, (m) => m.toUpperCase());
  }
}

function isRegularFile(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}

/**
 * True only for fully qualified absolute paths: on POSIX starts with `/`; on Windows
 * requires a drive root (`C:\...` / `C:/...`) or UNC share (`\\server\share...`),
 * rejecting drive-relative paths such as `\Tools` or `/Tools`.
 */
export function isFullyAbsolute(p, { win = IS_WIN } = {}) {
  const s = String(p ?? "");
  if (!win) return posix.isAbsolute(s);
  return /^[A-Za-z]:[\\/]/.test(s) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(s);
}

/** Search only fully qualified absolute directories in PATH (never cwd or drive-relative dirs). */
export function findOnPath(name, pathEnv = process.env.PATH || "", pathext = process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM") {
  const dirs = String(pathEnv).split(delimiter).map((d) => d.trim().replace(/^"(.*)"$/, "$1")).filter((d) => d && isFullyAbsolute(d));
  const exts = IS_WIN
    ? [...new Set(String(pathext).split(";").map((e) => e.trim().toLowerCase()).filter(Boolean))]
    : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = join(dir, `${name}${ext}`);
      if (isRegularFile(full)) return full;
    }
  }
  return null;
}

/** Resolve git from trusted absolute PATH entries only (prevents Windows CWD hijacking). */
export function findGit(pathEnv = process.env.PATH || "") {
  return findOnPath("git", pathEnv, IS_WIN ? ".EXE" : "");
}

/** Resolve Windows taskkill.exe from System32 or trusted absolute PATH entries only. */
export function findTaskkill(pathEnv = process.env.PATH || "") {
  const winRoot = process.env.SystemRoot || process.env.windir;
  if (winRoot && isFullyAbsolute(winRoot, { win: true })) {
    const sys = join(winRoot, "System32", "taskkill.exe");
    if (isRegularFile(sys)) return sys;
  }
  return findOnPath("taskkill", pathEnv, ".EXE");
}

/** Resolve the shell for the official installer from trusted system directories or absolute PATH. */
export function findInstallShell(pathEnv = process.env.PATH || "") {
  if (IS_WIN) {
    const winRoot = process.env.SystemRoot || process.env.windir;
    if (winRoot && isFullyAbsolute(winRoot, { win: true })) {
      const ps = join(winRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      if (isRegularFile(ps)) return ps;
    }
    return findOnPath("powershell", pathEnv, ".EXE") || findOnPath("pwsh", pathEnv, ".EXE");
  }
  for (const p of ["/bin/bash", "/usr/bin/bash"]) if (isRegularFile(p)) return p;
  return findOnPath("bash", pathEnv, "");
}

/** Resolve curl from trusted POSIX system directories or absolute PATH entries. */
export function findCurl(pathEnv = process.env.PATH || "") {
  for (const p of ["/usr/bin/curl", "/bin/curl", "/opt/homebrew/bin/curl", "/usr/local/bin/curl"]) {
    if (isRegularFile(p)) return p;
  }
  return findOnPath("curl", pathEnv, "");
}

export const POSIX_FALLBACK_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/** Keep only fully qualified absolute directories from PATH (strips empty, ".", relative and drive-relative entries). */
export function sanitizedPath(pathEnv = process.env.PATH || "", { win = IS_WIN } = {}) {
  const p = win ? win32 : posix;
  return String(pathEnv)
    .split(p.delimiter)
    .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
    .filter((d) => d && isFullyAbsolute(d, { win }))
    .join(p.delimiter);
}

/**
 * Shallow copy of env whose PATH (or Path on Windows) contains only fully qualified absolute
 * directories. Never produces an empty PATH (which POSIX/Bash treats as "." / cwd): falls back
 * to trusted system directories, or returns null when none can be constructed safely.
 */
export function envWithSanitizedPath(env = process.env, { win = IS_WIN } = {}) {
  const out = { ...env };
  if (win) {
    const keys = Object.keys(out).filter((k) => k.toLowerCase() === "path");
    const raw = keys.map((k) => out[k]).find((v) => typeof v === "string" && v) || "";
    for (const k of keys.slice(1)) delete out[k];
    const key = keys[0] || "PATH";
    let clean = sanitizedPath(raw, { win: true });
    if (!clean) {
      const winRoot = out.SystemRoot || out.windir;
      if (winRoot && isFullyAbsolute(winRoot, { win: true })) {
        clean = [win32.join(winRoot, "System32"), win32.join(winRoot, "System32", "WindowsPowerShell", "v1.0")].join(win32.delimiter);
      } else {
        return null;
      }
    }
    out[key] = clean;
    return out;
  }
  // POSIX is case-sensitive: only uppercase PATH controls command lookup.
  const clean = sanitizedPath(out.PATH || "", { win: false });
  out.PATH = clean || POSIX_FALLBACK_PATH;
  return out;
}

/** Root of everything the plugin stores: config, model cache, job records. */
export function dataDir() {
  return canonicalPath(process.env.CC_AGY_HOME || join(homedir(), ".cc-agy"));
}

/** Create a private directory (owner-only on POSIX; Windows ignores the mode). */
export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export const GIT_TIMEOUT_MS = 30000;

const PATHSPEC_ENV_KEYS = new Set([
  "GIT_LITERAL_PATHSPECS", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS",
]);

/** Locale variables replaced by LC_ALL=C for git, which then prints its messages in English. */
const LOCALE_ENV_KEYS = new Set(["LC_ALL", "LANGUAGE"]);

export function gitChildEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    const key = IS_WIN ? k.toUpperCase() : k;
    if (PATHSPEC_ENV_KEYS.has(key) || LOCALE_ENV_KEYS.has(key)) continue;
    out[k] = v;
  }
  out.LC_ALL = "C";
  return out;
}

/**
 * Run git with argv (never through a shell). `--no-optional-locks` keeps read-only
 * queries such as `git status` from refreshing and rewriting the user's index, and
 * pathspec override env vars (`GIT_*_PATHSPECS`) are stripped so explicit pathspecs
 * behave deterministically. Git runs with LC_ALL=C, because telling "not a git
 * repository" apart from other fatal errors (both exit 128) needs git's English message;
 * paths are unaffected, since they are read with -z and core.quotepath=off.
 */
export function git(cwd, args, { maxBuffer = 64 * 1024 * 1024, timeout = GIT_TIMEOUT_MS, deadline = null } = {}) {
  const computeTimeout = () => {
    let eff = timeout;
    if (deadline != null) {
      const left = deadline - Date.now();
      if (left <= 0) return 0;
      eff = eff != null ? Math.min(eff, left) : left;
    } else if (eff != null && eff <= 0) {
      return 0;
    }
    return eff != null ? Math.max(1, Math.floor(eff)) : undefined;
  };
  if (computeTimeout() === 0) {
    const error = Object.assign(new Error("git timed out before starting"), { code: "ETIMEDOUT" });
    return { ok: false, status: null, stdout: "", stderr: error.message, error };
  }
  const gitExe = findGit();
  if (!gitExe) {
    const error = Object.assign(new Error("git executable not found on PATH"), { code: "ENOENT", gitMissing: true });
    return { ok: false, status: null, stdout: "", stderr: error.message, error };
  }
  const effTimeout = computeTimeout();
  if (effTimeout === 0) {
    const error = Object.assign(new Error("git timed out before starting"), { code: "ETIMEDOUT" });
    return { ok: false, status: null, stdout: "", stderr: error.message, error };
  }
  const r = spawnSync(gitExe, ["--no-optional-locks", "-c", "core.quotepath=off", ...args],
    { cwd, env: gitChildEnv(), encoding: "utf8", windowsHide: true, maxBuffer, timeout: effTimeout });
  const ok = r.status === 0 && !r.error;
  return { ok, status: r.status, stdout: r.stdout || "", stderr: r.stderr || (r.error ? r.error.message : ""), error: r.error };
}

/** Like git(), but throws with git's message when the command fails. */
export function gitOrThrow(cwd, args, opts) {
  const r = git(cwd, args, opts);
  if (!r.ok) throw new Error(`git ${args.join(" ")} failed: ${(r.stderr || "").trim().split("\n")[0] || `exit ${r.status}`}`);
  return r.stdout;
}

function isInside(parent, child) {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Parse a single LF-terminated record from a git plumbing command (such as `git rev-parse`).
 * Strictly strips only the single trailing LF (`\n`) record terminator (never whitespace
 * and never `\r`) and rejects missing framing or embedded CR/LF/NUL characters.
 */
export function parseGitLine(stdout) {
  if (!stdout) return { value: "", error: null };
  if (!stdout.endsWith("\n")) return { value: "", error: "git output missing trailing LF terminator" };
  const value = stdout.slice(0, -1);
  if (/[\r\n\0]/.test(value)) return { value: "", error: "git metadata path contains an unsupported CR/LF/NUL character" };
  return { value, error: null };
}

/**
 * Inspect git state paths for write protection. Distinguishes a non-git workspace from a
 * git metadata lookup failure, and includes any alternate GIT_INDEX_FILE (plus its lock
 * file) when it lies outside the git directory. Each path is queried individually so
 * embedded newlines in POSIX filenames cannot silently truncate or misalign results.
 * Returns { isRepo, paths, error }.
 */
export function inspectGitPaths(root, opts) {
  const probe = git(root, ["rev-parse", "--is-inside-work-tree"], opts);
  const hasDotGit = existsSync(join(root, ".git"));
  if (!probe.ok) {
    if (!hasDotGit && probe.error?.gitMissing) return { isRepo: false, paths: [], error: null };
    if (!hasDotGit && !probe.error && probe.status !== null && /not a git repository/i.test(probe.stderr)) {
      return { isRepo: false, paths: [], error: null };
    }
    return { isRepo: true, paths: [], error: (probe.stderr || probe.error?.message || `git rev-parse exited ${probe.status}`).trim().split("\n")[0] };
  }
  const queryPath = (revArgs) => {
    const r = git(root, ["rev-parse", ...revArgs], opts);
    if (!r.ok) return { error: (r.stderr || r.error?.message || `git rev-parse exited ${r.status}`).trim().split("\n")[0] };
    return parseGitLine(r.stdout);
  };
  const absR = queryPath(["--absolute-git-dir"]);
  if (absR.error) return { isRepo: true, paths: [], error: absR.error };
  const commonR = queryPath(["--git-common-dir"]);
  if (commonR.error) return { isRepo: true, paths: [], error: commonR.error };
  const indexR = queryPath(["--git-path", "index"]);
  if (indexR.error) return { isRepo: true, paths: [], error: indexR.error };
  const canonRoot = canonicalPath(root);
  const dirs = new Set([canonicalPath(resolve(canonRoot, ".git"))]);
  if (absR.value) dirs.add(canonicalPath(absR.value));
  if (commonR.value) dirs.add(canonicalPath(resolve(canonRoot, commonR.value)));
  const paths = new Set(dirs);
  if (indexR.value) {
    const idx = canonicalPath(resolve(canonRoot, indexR.value));
    if (![...dirs].some((d) => isInside(d, idx))) {
      paths.add(idx);
      paths.add(`${idx}.lock`);
    }
  }
  return { isRepo: true, paths: [...paths], error: null };
}

export function gitRoot(cwd, opts) {
  let st;
  try { st = statSync(cwd); } catch (e) { throw new Error(`Workspace directory does not exist: ${resolve(cwd)} (${e.code || e.message})`); }
  if (!st.isDirectory()) throw new Error(`Workspace path is not a directory: ${resolve(cwd)}`);
  const r = git(cwd, ["rev-parse", "--show-toplevel"], opts);
  if (r.ok) {
    const parsed = parseGitLine(r.stdout);
    if (parsed.error) throw new Error(`Could not determine git workspace root: ${parsed.error}`);
    if (parsed.value) return canonicalPath(parsed.value);
  }
  if (r.error) {
    if (r.error.gitMissing) return null;
    const detail = (r.error.message || r.stderr || "git execution failed").trim().split("\n")[0];
    throw new Error(`Could not determine git workspace root: ${detail}`);
  }
  if (r.status !== null && /not a git repository/i.test(r.stderr)) return null;
  const detail = (r.stderr || `git rev-parse exited ${r.status}`).trim().split("\n")[0];
  throw new Error(`Could not determine git workspace root: ${detail}`);
}

/** The directory agy runs in: the git top level when there is one, else cwd. */
export function workspaceRoot(cwd = process.cwd(), opts) {
  return gitRoot(cwd, opts) || canonicalPath(cwd);
}

/** Stable, readable key for a workspace (used for job directories). */
export function workspaceKey(root) {
  const norm = IS_WIN ? root.toLowerCase() : root;
  const slug = basename(root).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "workspace";
  const hash = createHash("sha256").update(norm).digest("hex").slice(0, 12);
  return `${slug}-${hash}`;
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/** Write JSON atomically (temp file + rename) so readers never see half a file. */
export function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, file);
  } catch (e) {
    try { unlinkSync(tmp); } catch {}
    throw e;
  }
}

export function configFile() {
  return join(dataDir(), "config.json");
}

export function readConfig() {
  return readJson(configFile(), {}) || {};
}

export function writeConfig(cfg) {
  ensureDir(dataDir());
  writeJson(configFile(), cfg);
}

export function stateFile() {
  return join(dataDir(), "state.json");
}

export function readState() {
  return readJson(stateFile(), {}) || {};
}

export function writeState(state) {
  ensureDir(dataDir());
  writeJson(stateFile(), state);
}
