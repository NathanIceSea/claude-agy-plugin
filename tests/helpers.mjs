// Shared helpers for the test suite (not a test file itself).
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const COMPANION = join(HERE, "..", "plugins", "agy", "scripts", "agy-companion.mjs");
export const SESSION_HOOK = join(HERE, "..", "plugins", "agy", "scripts", "session-hook.mjs");
export const FAKE_AGY = join(HERE, "fixtures", "fake-agy.mjs");

/**
 * A fresh temporary directory, named the way the file system really names it. TEMP can
 * be an 8.3 short path on Windows (GitHub's runners use C:\Users\RUNNER~1\...) or sit
 * behind a symlink (/var -> /private/var on macOS); git and the plugin report the real
 * path, so tests that compare paths must start from it too.
 */
export function tempDir(prefix = "cc-agy-test-") {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  created.push(dir);
  return dir;
}

// Every test file runs in its own process; remove its temporary directories when it exits.
// Set CC_AGY_KEEP_TEST_DIRS=1 to keep them for debugging a failure.
const created = [];
process.on("exit", () => {
  if (process.env.CC_AGY_KEEP_TEST_DIRS === "1") return;
  for (const dir of created) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 2 }); } catch {}
  }
});

// An empty git configuration, so the developer's global and system settings (hooks,
// autocrlf, signing, default branch...) cannot change what the tests observe.
const EMPTY_GITCONFIG = join(tempDir("cc-agy-gitconfig-"), "gitconfig");
writeFileSync(EMPTY_GITCONFIG, "");

/**
 * Env for git in tests: without repository-redirection variables that can hijack the
 * temporary repos, and with the user's global and system git configuration switched off.
 */
export function cleanGitEnv(base = process.env) {
  const env = { ...base };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) {
    delete env[k];
  }
  env.GIT_CONFIG_GLOBAL = EMPTY_GITCONFIG;
  env.GIT_CONFIG_NOSYSTEM = "1";
  return env;
}

export function gitSync(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: cleanGitEnv() });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

/** A git repository with the given files committed (or left untracked with commit: false). */
export function makeRepo(files = {}, { commit = true } = {}) {
  const dir = tempDir("cc-agy-repo-");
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
  const home = tempDir("cc-agy-home-");
  const log = join(home, "fake-agy.log");
  const convs = join(home, "fake-agy-convs.json");
  const base = cleanGitEnv();
  // Tests run inside a Claude Code session may inherit its session variables.
  delete base.CLAUDE_CODE_SESSION_ID;
  delete base.CC_AGY_CLAUDE_SESSION_ID;
  delete base.CC_AGY_TRANSCRIPT;
  return {
    home,
    log,
    convs,
    env: {
      ...base,
      CC_AGY_BIN: FAKE_AGY,
      CC_AGY_HOME: home,
      CC_AGY_SANDBOX: "1",
      // Never read the developer's real agy settings (its "model" names agy's current model).
      CC_AGY_SETTINGS: join(home, "agy-settings.json"),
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
