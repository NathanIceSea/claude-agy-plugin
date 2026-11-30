// Running the agy CLI: locating the binary, the version check, `agy models`,
// `agy conversations list`, and one headless run as a plain subprocess with stream-json
// output, bounded by a deadline and stoppable by its owner.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir, release } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { IS_WIN, findOnPath, findTaskkill, isFullyAbsolute, readState, writeState } from "./paths.mjs";
import { cacheIsFresh, parseModels, readModelCache, writeModelCache } from "./models.mjs";

export const MIN_AGY_VERSION = "1.5.7";
/** Prompts longer than this go through stdin (stream-json) instead of argv. */
export const ARGV_PROMPT_LIMIT = 16000;
/** A run is not started (or retried) with less time than this left before its deadline. */
export const MIN_ATTEMPT_SEC = 20;
const STDERR_KEEP = 64 * 1024;
const TOOL_OUTPUT_KEEP = 2000;
const KILL_GRACE_MS = 5000;

function isRegularFile(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}

export function findAgy() {
  const env = process.env.AGY_BIN;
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
 * The command line for running agy. AGY_BIN may point at a .mjs/.js file, which is run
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
  if (timeout !== null && timeout <= 0) return null;
  const r = agySync(exe, ["--version"], { encoding: "utf8", timeout });
  const m = /(\d+\.\d+\.\d+)/.exec(`${r.stdout || ""} ${r.stderr || ""}`);
  return m ? m[1] : null;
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

/** agy's own settings file (read only; AGY_SETTINGS overrides the location for tests). */
export function agyUserSettingsFile() {
  return process.env.AGY_SETTINGS || join(homedir(), ".gemini", "antigravity-cli", "settings.json");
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
 * { models, live, cached, error }: `live` says whether this call reached agy's backend.
 */
export function listModels(exe, { force = false, timeoutMs = 60000, deadline = null } = {}) {
  const fp = agyFingerprint(exe);
  const cache = readModelCache();
  if (!force && cacheIsFresh(cache, fp)) return { models: cache.models, live: false, cached: true, error: null };
  const timeout = remainingTimeout(timeoutMs, deadline);
  if (timeout !== null && timeout <= 0) {
    const error = "Timed out before querying agy models.";
    if (cache && cache.models && cache.models.length) return { models: cache.models, live: false, cached: true, stale: true, error };
    return { models: [], live: false, cached: false, error };
  }
  const r = agySync(exe, ["models"], { encoding: "utf8", timeout });
  const models = r.status === 0 ? parseModels(r.stdout) : [];
  if (models.length) {
    writeModelCache({ fingerprint: fp, fetchedAt: new Date().toISOString(), models });
    return { models, live: true, cached: false, error: null };
  }
  const error = (r.stderr || r.error?.message || `agy models exited ${r.status}`).trim();
  if (cache && cache.models && cache.models.length) return { models: cache.models, live: false, cached: true, stale: true, error };
  return { models: [], live: false, cached: false, error };
}

/**
 * agy's saved conversations from `agy conversations list --limit 0` (a text table:
 * ID, SIZE, MODIFIED, STATUS, TITLE). Returns { map, complete } where `complete` is true
 * only when the list was explicitly empty or every non-empty data row after the header
 * parsed cleanly; returns null when the output is unrecognized.
 */
export function parseConversationList(text) {
  const raw = String(text ?? "");
  const map = new Map();
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  let sawHeader = false;
  let unparsed = 0;
  for (const trimmed of lines) {
    if (/^ID\s+SIZE\s+MODIFIED/i.test(trimmed)) { sawHeader = true; continue; }
    if (/^[-─=+\s]+$/.test(trimmed)) continue;
    const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+(\d+(?:\.\d+)?\s*[KMGT]?B)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?\s+(\S+)(?:\s+(.*))?$/i.exec(trimmed);
    if (m) {
      const [y, mo, d] = m[3].split("-").map(Number);
      const [h, mi] = m[4].split(":").map(Number);
      const sec = m[5] ? Number(m[5]) : 0;
      map.set(m[1].toLowerCase(), {
        size: m[2],
        modifiedAt: new Date(y, mo - 1, d, h, mi, sec).getTime(),
        status: m[6],
        title: (m[7] || "").trim(),
      });
    } else if (sawHeader) {
      unparsed++;
    }
  }
  if (!sawHeader && !map.size) {
    if (lines.every((l) => /^No saved conversations\.?$/i.test(l))) return { map, complete: true };
    return null;
  }
  return { map, complete: sawHeader && unparsed === 0 };
}

export function listAgyConversations(exe, timeoutMs = 60000) {
  const r = agySync(exe, ["conversations", "list", "--limit", "0", "--sort", "age"], { encoding: "utf8", timeout: Math.max(1000, timeoutMs) });
  if (r.status !== 0) return null;
  return parseConversationList(`${r.stdout || ""}`);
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
  if (process.env.AGY_CC_SANDBOX === "0") return { available: false, method: "env", detail: "AGY_CC_SANDBOX=0" };
  if (process.env.AGY_CC_SANDBOX === "1") return { available: true, method: "env", detail: "AGY_CC_SANDBOX=1" };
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

/** Errors seen intermittently on Windows that succeed on retry. */
export function isTransientError(text) {
  return /empty conversation id|initialized by another opener/i.test(String(text ?? ""));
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

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

function groupAlive(pid) {
  return alive(-pid) || alive(pid);
}

/**
 * Stop a process and its descendants. On POSIX the child was started as the leader of
 * its own process group, which is signalled and checked as a whole (TERM, then KILL after
 * a grace period); on Windows taskkill /T removes the tree. Returns whether the stop succeeded.
 */
export function killTree(pid) {
  if (!pid) return false;
  if (IS_WIN) {
    const taskkill = findTaskkill();
    if (taskkill) {
      const r = spawnSync(taskkill, ["/T", "/F", "/PID", String(pid)], { windowsHide: true, encoding: "utf8", timeout: 10000 });
      if (r.status === 0 && !r.error) return true;
    }
    // Best-effort fallback stops only the main process; descendants cannot be confirmed.
    try { process.kill(pid); } catch {}
    return false;
  }
  let signalledGroup = false;
  try { process.kill(-pid, "SIGTERM"); signalledGroup = true; } catch {
    try { process.kill(pid, "SIGTERM"); } catch { return !groupAlive(pid); }
  }
  const until = Date.now() + KILL_GRACE_MS;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  const check = () => (signalledGroup ? groupAlive(pid) : alive(pid));
  while (Date.now() < until && check()) Atomics.wait(sleeper, 0, 0, 100);
  if (check()) {
    try { process.kill(-pid, "SIGKILL"); } catch { try { process.kill(pid, "SIGKILL"); } catch {} }
  }
  return !check();
}

/**
 * One headless run. Resolves to { exitCode, result, init, tools, text, conversationId,
 * stderr, timedOut, cancelled, spawnError, stdinError }.
 * hooks.onEvent receives compact progress records; hooks.shouldStop() is polled once a
 * second and stops the run when it returns true.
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
    let forceClose = null;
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
    const stopChild = () => {
      if (!killTree(child.pid)) killFailed = true;
      if (!forceClose) {
        forceClose = setTimeout(() => {
          try { child.stdout?.destroy(); child.stderr?.destroy(); } catch {}
          try { child.unref(); } catch {}
          finish({ exitCode: null, timedOut, cancelled, killFailed });
        }, KILL_GRACE_MS + 2000);
      }
    };
    // agy enforces --print-timeout itself; this backstop covers a hang, and the poller
    // carries out a cancel request.
    const backstop = opts.timeoutSec ? setTimeout(() => { timedOut = true; stopChild(); }, (opts.timeoutSec + 15) * 1000) : null;
    const poller = hooks.shouldStop ? setInterval(() => {
      if (!cancelled && hooks.shouldStop()) { cancelled = true; stopChild(); }
    }, 1000) : null;
    const finish = (extra) => {
      if (settled) return;
      settled = true;
      if (backstop) clearTimeout(backstop);
      if (poller) clearInterval(poller);
      if (forceClose) clearTimeout(forceClose);
      handle(buf.trim());
      resolve({ stderr, init: col.state.init, result: col.state.result, tools: col.state.tools, text: col.state.text,
        conversationId: col.state.conversationId, timedOut, cancelled, killFailed, stdinError, ...extra });
    };
    child.on("error", (e) => finish({ exitCode: null, spawnError: e.message }));
    child.on("close", (code) => finish({ exitCode: code, timedOut: timedOut || code === 3 }));
  });
}

/**
 * Run with retries for the known transient Windows failures, all within one deadline
 * (ms since epoch): every attempt gets only the time that is left.
 */
export async function runAgy(exe, opts, hooks = {}, { retries = 2, delays = [2000, 5000] } = {}) {
  let last = null;
  const cancelledResult = () => ({ exitCode: null, timedOut: false, cancelled: true, stderr: "", tools: [], text: "", result: null, init: null, conversationId: null });
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (hooks.shouldStop?.()) return last ? { ...last, cancelled: true } : cancelledResult();
    const left = opts.deadline ? Math.floor((opts.deadline - Date.now()) / 1000) : opts.timeoutSec;
    const minNeeded = attempt === 0 ? 5 : MIN_ATTEMPT_SEC;
    if (opts.deadline && left < minNeeded) {
      if (last) break;
      return { exitCode: null, timedOut: true, notStarted: true, stderr: "", tools: [], text: "", result: null, init: null, conversationId: null };
    }
    last = await runAgyOnce(exe, { ...opts, timeoutSec: left }, hooks);
    const errText = `${last.result?.error || ""}\n${last.stderr || ""}`;
    if (last.cancelled || hooks.shouldStop?.() || !isTransientError(errText) || attempt === retries) break;
    hooks.onEvent?.({ kind: "retry", attempt: attempt + 1, reason: errText.trim().split("\n")[0] });
    await new Promise((r) => setTimeout(r, delays[attempt] ?? 5000));
  }
  return last;
}
