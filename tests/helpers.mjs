// Shared helpers for the test suite (not a test file itself).
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const COMPANION = join(HERE, "..", "plugins", "agy", "scripts", "agy-companion.mjs");
export const SESSION_HOOK = join(HERE, "..", "plugins", "agy", "scripts", "session-hook.mjs");
export const FAKE_AGY = join(HERE, "fixtures", "fake-agy.mjs");

export function tempDir(prefix = "agy-cc-test-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Env without git repository-redirection variables that can hijack temporary repos. */
export function cleanGitEnv(base = process.env) {
  const env = { ...base };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) {
    delete env[k];
  }
  return env;
}

export function gitSync(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: cleanGitEnv() });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

/** A git repository with the given files committed (or left untracked with commit: false). */
export function makeRepo(files = {}, { commit = true } = {}) {
  const dir = tempDir("agy-cc-repo-");
  gitSync(dir, "init", "-q");
  gitSync(dir, "config", "user.email", "test@example.com");
  gitSync(dir, "config", "user.name", "test");
  gitSync(dir, "config", "commit.gpgsign", "false");
  writeFiles(dir, files);
  if (commit && Object.keys(files).length) {
    gitSync(dir, "add", "-A");
    gitSync(dir, "commit", "-qm", "init");
  }
  return dir;
}

export function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

/** Environment for running the companion against the fake agy. */
export function fakeEnv(extra = {}) {
  const home = tempDir("agy-cc-home-");
  const log = join(home, "fake-agy.log");
  const convs = join(home, "fake-agy-convs.json");
  const base = cleanGitEnv();
  delete base.AGY_CC_CLAUDE_SESSION;
  delete base.AGY_CC_TRANSCRIPT;
  return {
    home,
    log,
    convs,
    env: {
      ...base,
      AGY_BIN: FAKE_AGY,
      AGY_CC_HOME: home,
      AGY_CC_SANDBOX: "1",
      // Never read the developer's real agy settings (its "model" names agy's current model).
      AGY_SETTINGS: join(home, "agy-settings.json"),
      FAKE_AGY_LOG: log,
      FAKE_AGY_CONVS: convs,
      FAKE_AGY_STATE: join(home, "fake-agy.count"),
      ...extra,
    },
  };
}

export function readFakeLog(log) {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8").trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}

/** Run the companion; resolves { code, stdout, stderr }. */
export function runCompanion(args, { cwd, env }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [COMPANION, ...args], { cwd, env, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** Write an input file the way a slash command does, and return its path. */
export function inputFile(dir, content) {
  const p = join(dir, `input-${Math.random().toString(36).slice(2)}.txt`);
  writeFileSync(p, content);
  return p;
}
