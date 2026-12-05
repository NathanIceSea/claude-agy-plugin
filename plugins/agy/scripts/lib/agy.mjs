// Running the agy CLI: locating the binary, the version check, `agy models`,
// `agy conversations list`, and one headless run as a plain subprocess with stream-json
// output, bounded by a deadline and stoppable by its owner.
import { execFile, spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir, release } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { IS_WIN, findOnPath, findTaskkill, isFullyAbsolute, readState, writeState } from "./paths.mjs";
import { cacheIsFresh, parseModels, readModelCache, writeModelCache } from "./models.mjs";

/** The oldest agy the plugin supports; an older one still runs, and each run and the health check suggest updating. */
export const MIN_AGY_VERSION = "1.5.23";
/** Prompts longer than this go through stdin (stream-json) instead of argv. */
export const ARGV_PROMPT_LIMIT = 16000;
/** Minimum user-specified timeout and remaining budget for a soft-denial follow-up. */
export const MIN_ATTEMPT_SEC = 20;
const STDERR_KEEP = 64 * 1024;
const TOOL_OUTPUT_KEEP = 2000;
const KILL_GRACE_MS = 5000;
/** The longest delay a Node timer accepts. */
const MAX_TIMER_MS = 2 ** 31 - 1;

function isRegularFile(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}

export function findAgy() {
  const env = process.env.CC_AGY_BIN;
  if (env) {
    const abs = resolvePath(env);
    if (isRegularFile(abs)) return abs;
  }
  const localApp = process.env.LOCALAPPDATA && isFullyAbsolute(process.env.LOCALAPPDATA, { win: true })
    ? process.env.LOCALAPPDATA : join(homedir(), "AppData", "Local");
  const candidates = IS_WIN
    ? [join(localApp, "agy", "bin", "agy.exe")]
    : [join(homedir(), ".local", "bin", "agy"), "/usr/local/bin/agy", "/opt/homebrew/bin/agy", "/usr/bin/agy"];
  for (const c of candidates) if (isRegularFile(c)) return c;
  return findOnPath("agy");
}

/**
 * The command line for running agy. CC_AGY_BIN may point at a .mjs/.js file, which is run
 * with this Node binary; the test suite uses that to stand in a fake agy.
 */
export function agyCommand(exe, args) {
  return /\.(mjs|cjs|js)$/i.test(exe) ? [process.execPath, [exe, ...args]] : [exe, args];
}

export function agySync(exe, args, opts) {
  const [cmd, argv] = agyCommand(exe, args);
  return spawnSync(cmd, argv, { windowsHide: true, ...opts });
}

function remainingTimeout(timeoutMs, deadline) {
  let eff = timeoutMs;
  if (deadline != null) {
    const left = deadline - Date.now();
    if (left <= 0) return 0;
    eff = eff != null ? Math.min(eff, left) : left;
  }
  if (eff == null) return null;
  if (eff <= 0) return 0;
  return Math.max(1, Math.floor(eff));
}

export function agyVersion(exe, timeoutOrOpts = 20000) {
  const { timeoutMs = 20000, deadline = null } =
    typeof timeoutOrOpts === "number" ? { timeoutMs: timeoutOrOpts } : (timeoutOrOpts || {});
  const timeout = remainingTimeout(timeoutMs, deadline);
  if (timeout !== null && timeout <= 0) return { state: "failed", error: "timed out before querying agy version" };
  const r = agySync(exe, ["--version"], { encoding: "utf8", timeout });
  if (r.error || r.status !== 0) return { state: "failed", error: describeFailure(r, timeout) };
  const m = /(\d+\.\d+\.\d+)/.exec(String(r.stdout || ""));
  return m ? { state: "ok", version: m[1] } : { state: "unrecognized", raw: String(r.stdout || "") };
}

/**
 * Why an agy command failed: its exit status (or a timeout or start error) and the end of
 * its stderr. The output of a failed command is never read for meaning.
 */
export function describeFailure(r, timeoutMs = null) {
  const why = r.error?.code === "ETIMEDOUT" ? `timed out${timeoutMs ? ` after ${Math.round(timeoutMs / 1000)} s` : ""}`
    : r.error ? r.error.message : r.signal ? `killed by ${r.signal}` : `exit ${r.status}`;
  const tail = String(r.stderr || "").trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 300);
  return tail ? `${why}: ${tail}` : why;
}

/** Raw command output for the user, indented and cut to maxLines. */
export function quoteOutput(raw, maxLines = 20) {
  const lines = String(raw || "").replace(/\s+$/, "").split(/\r?\n/);
  const shown = lines.slice(0, maxLines).map((l) => `    ${l}`).join("\n");
  return lines.length > maxLines ? `${shown}\n    … ${lines.length - maxLines} more line(s)` : shown;
}

export function compareSemver(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** agy's own settings file (read only; CC_AGY_SETTINGS overrides the location for tests). */
export function agyUserSettingsFile() {
  return process.env.CC_AGY_SETTINGS || join(homedir(), ".gemini", "antigravity-cli", "settings.json");
}

/**
 * Without --model agy uses its current model (the one selected in agy's own CLI) and
 * does not report it. Its name is known only when agy's settings file records it.
 */
export function currentAgyModel() {
  try {
    const s = JSON.parse(readFileSync(agyUserSettingsFile(), "utf8"));
    if (typeof s.model === "string" && s.model.trim()) return s.model.trim();
  } catch {}
  return null;
}

/** Size + mtime of the binary: changes whenever agy updates itself. */
export function agyFingerprint(exe) {
  try {
    const st = statSync(exe);
    return `${st.size}|${Math.round(st.mtimeMs)}`;
  } catch {
    return null;
  }
}

/**
 * The model list for this account (`agy models` costs no tokens). Returns
 * { models, state, live, cached, stale, error, raw }, where state is:
 *   "ok"            this call read the list from agy (live);
 *   "cached"        a fresh cached list was used without calling agy;
 *   "failed"        agy models failed (exit status, timeout or start error), see error;
 *   "unrecognized"  agy models succeeded but printed no model row, raw holds its output.
 * A row is a line that starts with a model slug, the only clue trusted. An account always
 * has models, so a successful call without rows means a changed output, not an empty
 * list. After "failed" or "unrecognized", a cached list is returned as stale when one exists.
 */
export function listModels(exe, { force = false, timeoutMs = 60000, deadline = null } = {}) {
  const fp = agyFingerprint(exe);
  const cache = readModelCache();
  if (!force && cacheIsFresh(cache, fp)) return { models: cache.models, state: "cached", live: false, cached: true, error: null };
  const fallback = (state, error, raw = null) => (cache && cache.models && cache.models.length
    ? { models: cache.models, state, live: false, cached: true, stale: true, error, raw }
    : { models: [], state, live: false, cached: false, error, raw });
  const timeout = remainingTimeout(timeoutMs, deadline);
  if (timeout !== null && timeout <= 0) return fallback("failed", "timed out before querying agy models");
  const r = agySync(exe, ["models"], { encoding: "utf8", timeout });
  if (r.error || r.status !== 0) return fallback("failed", describeFailure(r, timeout));
  const models = parseModels(r.stdout);
  if (!models.length) return fallback("unrecognized", "agy models printed no model the plugin recognizes", String(r.stdout || ""));
  writeModelCache({ fingerprint: fp, fetchedAt: new Date().toISOString(), models });
  return { models, state: "ok", live: true, cached: false, error: null };
}

const ROW_ID_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\s+(.*))?$/i;
const ROW_FIELDS_RE = /^(\d+(?:\.\d+)?\s*[KMGT]?B)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?\s+(\S+)(?:\s+(.*))?$/i;
const EMPTY_LIST_RE = /^No saved conversations found\.?$/i;

/**
 * Read the output of a successful `agy conversations list` (a text table for people, with
 * no machine-readable form). Only two clues are trusted, so a changed layout is noticed
 * instead of misread:
 *   - a row is a line that starts with a conversation id (a UUID); the size, modification
 *     time, status and title after it are read when they have the known layout, and a row
 *     whose fields cannot be read still proves that the conversation exists;
 *   - an empty list starts with "No saved conversations found." and has no UUID row.
 * Returns { ok: true, map, unreadRows } (unreadRows: the raw lines of rows whose fields
 * could not be read), or { ok: false, reason: "unrecognized", raw } when neither clue fits.
 */
export function parseConversationList(text) {
  const raw = String(text ?? "");
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const map = new Map();
  const unreadRows = [];
  for (const line of lines) {
    const row = ROW_ID_RE.exec(line);
    if (!row) continue;
    const id = row[1].toLowerCase();
    const f = ROW_FIELDS_RE.exec(row[2] || "");
    if (!f) {
      map.set(id, { size: null, modifiedAt: null, status: null, title: null });
      unreadRows.push(line);
      continue;
    }
    const [y, mo, d] = f[2].split("-").map(Number);
    const [h, mi] = f[3].split(":").map(Number);
    const modifiedAt = new Date(y, mo - 1, d, h, mi, f[4] ? Number(f[4]) : 0).getTime();
    map.set(id, { size: f[1], modifiedAt: Number.isFinite(modifiedAt) ? modifiedAt : null, status: f[5], title: (f[6] || "").trim() });
  }
  if (map.size) return { ok: true, map, unreadRows };
  if (lines.length && EMPTY_LIST_RE.test(lines[0])) return { ok: true, map, unreadRows };
  return { ok: false, reason: "unrecognized", raw };
}

/**
 * agy's saved conversations (`agy conversations list --limit 0`). Returns the parsed list
 * ({ ok: true, map, unreadRows }), or { ok: false, reason, raw | detail } when agy failed
 * ("failed": non-zero exit, timeout or start error) or printed something unrecognized.
 */
export function listAgyConversations(exe, timeoutMs = 60000) {
  const timeout = Math.max(1000, timeoutMs);
  const r = agySync(exe, ["conversations", "list", "--limit", "0", "--sort", "age"], { encoding: "utf8", timeout });
  if (r.error || r.status !== 0) return { ok: false, reason: "failed", detail: describeFailure(r, timeout) };
  return parseConversationList(`${r.stdout || ""}`);
}

/** One line describing why agy's list is unusable, followed by agy's raw output when there is one. */
export function describeListProblem(list, { maxLines = 20 } = {}) {
  if (!list || list.ok) return "";
  if (list.reason === "failed") return `agy's conversation list could not be read (${list.detail})`;
  return String(list.raw || "").trim()
    ? `agy's conversation list was printed in a form the plugin does not recognize. agy printed:\n${quoteOutput(list.raw, maxLines)}`
    : "agy's conversation list command printed nothing";
}

/**
 * Whether agy's terminal sandbox is usable here. A probe result (from /agy:setup --probe)
 * wins while agy is the same build that was probed; otherwise an OS heuristic.
 * Returns { available, method, detail }.
 */
export function sandboxStatus(exe = null) {
  const st = readState().sandbox;
  const sameBuild = !exe || !st?.fingerprint || st.fingerprint === agyFingerprint(exe);
  if (st && typeof st.available === "boolean" && sameBuild) return { available: st.available, method: "probe", detail: st.checkedAt };
  if (process.env.CC_AGY_SANDBOX === "0") return { available: false, method: "env", detail: "CC_AGY_SANDBOX=0" };
  if (process.env.CC_AGY_SANDBOX === "1") return { available: true, method: "env", detail: "CC_AGY_SANDBOX=1" };
  if (IS_WIN) {
    const build = Number(String(release()).split(".")[2] || 0);
    return { available: build >= 26100, method: "heuristic", detail: `Windows build ${build} (sandbox needs Windows 11 24H2 with the August 2026 update or later)` };
  }
  if (process.platform === "darwin") return { available: existsSync("/usr/bin/sandbox-exec"), method: "heuristic", detail: "macOS sandbox-exec" };
  const inContainer = existsSync("/.dockerenv") || existsSync("/run/.containerenv");
  return { available: !inContainer, method: "heuristic", detail: inContainer ? "container detected" : "Linux namespaces assumed" };
}

export function saveSandboxProbe(available, detail, exe = null) {
  const state = readState();
  state.sandbox = { available, detail, checkedAt: new Date().toISOString(), fingerprint: exe ? agyFingerprint(exe) : null };
  writeState(state);
}

/** argv for one run. */
export function buildArgs({ prompt, settingsPath, model, effort, conversation, addDirs = [], timeoutSec, jsonSchemaPath }) {
  const viaStdin = prompt.length > ARGV_PROMPT_LIMIT;
  const args = viaStdin ? ["-p=", "--input-format", "stream-json"] : ["-p", prompt];
  args.push("--output-format", "stream-json", "--disable-slash-commands", "--settings", settingsPath);
  if (timeoutSec) args.push("--print-timeout", `${Math.round(timeoutSec)}s`);
  if (model) args.push("--model", model);
  if (effort) args.push("--effort", effort);
  if (conversation) args.push("--conversation", conversation);
  for (const d of addDirs) args.push("--add-dir", d);
  if (jsonSchemaPath) args.push("--json-schema", jsonSchemaPath);
  return { args, viaStdin };
}

/** Collapse the stream-json events of one run into what the caller needs. */
export function createEventCollector() {
  const state = { init: null, result: null, tools: [], text: "", conversationId: null };
  return {
    state,
    push(ev) {
      if (!ev || typeof ev !== "object") return null;
      if (ev.conversation_id) state.conversationId = ev.conversation_id;
      if (ev.event === "init") { state.init = ev.init || null; return { kind: "init", model: ev.init?.model }; }
      if (ev.event === "result") {
        state.result = ev.result || null;
        if (state.result?.conversation_id) state.conversationId = state.result.conversation_id;
        return { kind: "result", status: state.result?.status };
      }
      if (ev.event === "step_update") {
        const s = ev.step_update || {};
        if (s.conversation_id) state.conversationId = s.conversation_id;
        if (s.step_type === "agent_response" && s.text_delta) state.text += s.text_delta;
        if (s.step_type === "tool" && s.state && s.state !== "ACTIVE") {
          const t = s.tool_info || {};
          const entry = { name: t.name || s.tool_name || "tool", state: s.state, error: t.error?.message || null,
            output: t.output == null ? null : String(t.output).slice(0, TOOL_OUTPUT_KEEP),
            params: t.parameters || null, subagent: Boolean(s.subagent_info) };
          state.tools.push(entry);
          return { kind: "tool", ...entry };
        }
      }
      return null;
    },
  };
}

const EXIT_WAIT_MS = 2000;
const TASKKILL_TIMEOUT_MS = 10000;

async function waitUntil(check, ms) {
  const until = Date.now() + ms;
  while (!check()) {
    const left = until - Date.now();
    if (left <= 0) return false;
    await delay(Math.min(left, 100));
  }
  return true;
}

function groupSignal(pid, signal) {
  try {
    process.kill(-pid, signal);
    return "sent";
  } catch (e) {
    return e.code === "ESRCH" ? "gone" : "failed";
  }
}

function signalChild(child) {
  try { child.kill("SIGKILL"); } catch {}
}

function taskkillArgs(pid) {
  return ["/T", "/F", "/PID", String(pid)];
}

/** The second stop signal leaves no time for asynchronous cleanup. */
export function forceStop(pid) {
  if (!pid) return;
  if (!IS_WIN) {
    if (groupSignal(pid, "SIGKILL") !== "failed") return;
  } else {
    const taskkill = findTaskkill();
    if (taskkill && spawnSync(taskkill, taskkillArgs(pid), { windowsHide: true, timeout: 1000 }).status === 0) return;
  }
  try { process.kill(pid, "SIGKILL"); } catch {}
}

async function stopTree(child, exited) {
  if (!child.pid) return false;
  if (IS_WIN) {
    const taskkill = findTaskkill();
    const error = taskkill ? await new Promise((resolve) => {
      execFile(taskkill, taskkillArgs(child.pid), { windowsHide: true, timeout: TASKKILL_TIMEOUT_MS }, resolve);
    }) : true;
    if (!error) return waitUntil(exited, EXIT_WAIT_MS);
    if (exited() || child.exitCode !== null || child.signalCode !== null) return !error.killed;
  } else {
    const gone = () => groupSignal(child.pid, 0) === "gone";
    const term = groupSignal(child.pid, "SIGTERM");
    if (term !== "failed") {
      if (term === "gone" || await waitUntil(gone, KILL_GRACE_MS)) return waitUntil(exited, EXIT_WAIT_MS);
      if (groupSignal(child.pid, "SIGKILL") !== "failed") {
        return waitUntil(() => exited() && gone(), EXIT_WAIT_MS);
      }
    }
  }
  // Killing only agy gives no confirmation about its descendants.
  signalChild(child);
  await waitUntil(exited, EXIT_WAIT_MS);
  return false;
}

/**
 * One headless run. Resolves to { exitCode, result, init, tools, text, conversationId,
 * stderr, timedOut, cancelled, spawnError, stdinError }.
 * hooks.onEvent receives compact progress records; hooks.shouldStop() is polled once a
 * second and stops the run when it returns true. hooks.onExit runs when agy exits,
 * before waiting for its output pipes to close.
 */
export function runAgyOnce(exe, opts, hooks = {}) {
  const { args, viaStdin } = buildArgs(opts);
  return new Promise((resolve) => {
    let child;
    try {
      const [cmd, argv] = agyCommand(exe, args);
      child = spawn(cmd, argv, { cwd: opts.cwd, stdio: [viaStdin ? "pipe" : "ignore", "pipe", "pipe"], windowsHide: true, detached: !IS_WIN });
    } catch (e) {
      resolve({ exitCode: null, spawnError: e.message, stderr: "", tools: [], text: "", result: null, init: null, conversationId: null });
      return;
    }
    if (hooks.onSpawn && child.pid) hooks.onSpawn(child.pid);
    const col = createEventCollector();
    let buf = "";
    let stderr = "";
    let timedOut = false;
    let cancelled = false;
    let killFailed = false;
    let stdinError = null;
    let settled = false;
    let exited = false;
    let closed = false;
    let stopPromise = null;
    let closeTimer = null;
    let exitCode = null;
    let exitSignal = null;
    const handle = (line) => {
      if (!line) return;
      let ev;
      try { ev = JSON.parse(line); } catch { return; }
      const rec = col.push(ev);
      if (rec && hooks.onEvent) hooks.onEvent(rec);
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        handle(line);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-STDERR_KEEP); });
    if (viaStdin) {
      child.stdin.on("error", (e) => { stdinError = e.code || e.message; });
      child.stdin.end(JSON.stringify({ event: "user", message: { content: opts.prompt } }) + "\n");
    }
    const finish = (extra = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(backstop);
      clearInterval(poller);
      clearTimeout(closeTimer);
      handle(buf.trim());
      // Exit code 3 means agy reached its print timeout only when a limit was set.
      resolve({ exitCode, signalCode: exitSignal, stderr, ...col.state,
        timedOut: timedOut || (exitCode === 3 && Boolean(opts.timeoutSec)), cancelled, killFailed, stdinError, ...extra });
    };
    const abandonPipes = () => {
      killFailed = true;
      child.stdin?.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      finish();
    };
    const stopChild = () => {
      if (!stopPromise) {
        clearTimeout(backstop);
        clearTimeout(closeTimer);
        if (IS_WIN && exited) {
          abandonPipes();
          stopPromise = Promise.resolve();
          return stopPromise;
        }
        stopPromise = stopTree(child, () => exited).then((confirmed) => {
          killFailed = !confirmed;
          if (closed) finish();
          else closeTimer = setTimeout(abandonPipes, EXIT_WAIT_MS);
        });
      }
      return stopPromise;
    };
    // agy enforces --print-timeout; the backstop covers a hang. A limit beyond what a
    // timer can hold (about 24 days) is left to agy alone.
    const backstopMs = opts.timeoutSec ? (opts.timeoutSec + 15) * 1000 : null;
    const backstop = backstopMs && backstopMs <= MAX_TIMER_MS ? setTimeout(() => {
      timedOut = true;
      stopChild();
    }, backstopMs) : null;
    const poller = hooks.shouldStop ? setInterval(() => {
      if (!cancelled && hooks.shouldStop()) { cancelled = true; stopChild(); }
    }, 1000) : null;
    child.on("error", (e) => {
      if (!child.pid) finish({ spawnError: e.message });
    });
    child.on("exit", (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      hooks.onExit?.();
      clearTimeout(backstop);
      if (!stopPromise) {
        closeTimer = setTimeout(() => {
          if (IS_WIN) abandonPipes();
          else stopChild();
        }, EXIT_WAIT_MS);
      }
    });
    child.on("close", () => {
      closed = true;
      if (!stopPromise) finish();
    });
  });
}

/** Run once, after checking cancellation and the remaining time budget. */
export async function runAgy(exe, opts, hooks = {}) {
  const empty = { exitCode: null, stderr: "", tools: [], text: "", result: null, init: null, conversationId: null };
  if (hooks.shouldStop?.()) return { ...empty, cancelled: true, notStarted: true };
  const left = opts.deadline ? Math.floor((opts.deadline - Date.now()) / 1000) : opts.timeoutSec;
  if (opts.deadline && left < 5) return { ...empty, timedOut: true, notStarted: true };
  return runAgyOnce(exe, { ...opts, timeoutSec: left }, hooks);
}
