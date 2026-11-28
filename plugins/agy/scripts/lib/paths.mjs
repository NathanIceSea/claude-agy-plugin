// Locations: the plugin's data directory, the workspace root, and per-workspace keys.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

export const IS_WIN = process.platform === "win32";

/** Root of everything the plugin stores: config, model cache, job records. */
export function dataDir() {
  return process.env.AGY_CC_HOME ? resolve(process.env.AGY_CC_HOME) : join(homedir(), ".agy-cc");
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Run git with argv (never through a shell). */
export function git(cwd, args, { maxBuffer = 64 * 1024 * 1024 } = {}) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true, maxBuffer });
  return { ok: r.status === 0, status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", error: r.error };
}

export function gitRoot(cwd) {
  const r = git(cwd, ["rev-parse", "--show-toplevel"]);
  return r.ok && r.stdout.trim() ? resolve(r.stdout.trim()) : null;
}

/** The directory agy runs in: the git top level when there is one, else cwd. */
export function workspaceRoot(cwd = process.cwd()) {
  return gitRoot(cwd) || resolve(cwd);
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
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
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
