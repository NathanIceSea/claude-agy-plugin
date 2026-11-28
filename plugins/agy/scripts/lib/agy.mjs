// Running the agy CLI: locating the binary, the version check, `agy models`, and one
// headless run as a plain subprocess with stream-json output.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir, release } from "node:os";
import { join } from "node:path";
import { IS_WIN, readState, writeState } from "./paths.mjs";
import { cacheIsFresh, parseModels, readModelCache, writeModelCache } from "./models.mjs";

export const MIN_AGY_VERSION = "1.5.7";
/** Prompts longer than this go through stdin (stream-json) instead of argv. */
export const ARGV_PROMPT_LIMIT = 16000;

export function findAgy() {
  const env = process.env.AGY_BIN;
  if (env && existsSync(env)) return env;
  const candidates = IS_WIN
    ? [join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "agy", "bin", "agy.exe")]
    : [join(homedir(), ".local", "bin", "agy"), "/usr/local/bin/agy", "/opt/homebrew/bin/agy", "/usr/bin/agy"];
  for (const c of candidates) if (existsSync(c)) return c;
  const r = spawnSync(IS_WIN ? "where" : "sh", IS_WIN ? ["agy"] : ["-c", "command -v agy"], { encoding: "utf8", windowsHide: true });
  const hit = (r.stdout || "").split(/\r?\n/).map((s) => s.trim()).find((p) => p && existsSync(p));
  return hit || null;
}

/**
 * The command line for running agy. AGY_BIN may point at a .mjs/.js file, which is run
 * with this Node binary — the test suite uses that to stand in a fake agy.
 */
export function agyCommand(exe, args) {
  return /\.(mjs|cjs|js)$/i.test(exe) ? [process.execPath, [exe, ...args]] : [exe, args];
}

export function agySync(exe, args, opts) {
  const [cmd, argv] = agyCommand(exe, args);
  return spawnSync(cmd, argv, { windowsHide: true, ...opts });
}

export function agyVersion(exe) {
  const r = agySync(exe, ["--version"], { encoding: "utf8", timeout: 20000 });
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
 * How to name the model of a run that did not pass --model: agy does not report it in
 * that case, so show the user's default from agy's settings when one is set.
 */
export function describeDefaultModel() {
  try {
    const s = JSON.parse(readFileSync(agyUserSettingsFile(), "utf8"));
    if (typeof s.model === "string" && s.model.trim()) return `agy default (${s.model.trim()})`;
  } catch {}
  return "agy default";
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

/** The model list for this account, from cache when fresh (`agy models` costs no tokens). */
export function listModels(exe, { force = false } = {}) {
  const fp = agyFingerprint(exe);
  const cache = readModelCache();
  if (!force && cacheIsFresh(cache, fp)) return { models: cache.models, cached: true };
  const r = agySync(exe, ["models"], { encoding: "utf8", timeout: 60000 });
  const models = parseModels(r.stdout);
  if (models.length) writeModelCache({ fingerprint: fp, fetchedAt: new Date().toISOString(), models });
  else if (cache && cache.models && cache.models.length) return { models: cache.models, cached: true, stale: true, error: (r.stderr || "").trim() };
  return { models, cached: false, error: models.length ? null : (r.stderr || r.error?.message || "").trim() };
}

/**
 * Whether agy's terminal sandbox is usable here. A probe result (from /agy:setup --probe)
 * wins; otherwise an OS heuristic. Returns { available, method, detail }.
 */
export function sandboxStatus() {
  const st = readState().sandbox;
  if (st && typeof st.available === "boolean") return { available: st.available, method: "probe", detail: st.checkedAt };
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

export function saveSandboxProbe(available, detail) {
  const state = readState();
  state.sandbox = { available, detail, checkedAt: new Date().toISOString() };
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
            params: t.parameters || null, subagent: Boolean(s.subagent_info) };
          state.tools.push(entry);
          return { kind: "tool", ...entry };
        }
      }
      return null;
    },
  };
}

/**
 * One headless run. Resolves to
 * { exitCode, result, init, tools, conversationId, stderr, timedOut, spawnError }.
 * `onEvent` receives compact progress records (for job logs).
 */
export function runAgyOnce(exe, opts, { onEvent, onSpawn } = {}) {
  const { args, viaStdin } = buildArgs(opts);
  return new Promise((resolve) => {
    let child;
    try {
      const [cmd, argv] = agyCommand(exe, args);
      child = spawn(cmd, argv, { cwd: opts.cwd, stdio: [viaStdin ? "pipe" : "ignore", "pipe", "pipe"], windowsHide: true });
    } catch (e) {
      resolve({ exitCode: null, spawnError: e.message, stderr: "", tools: [], result: null, init: null, conversationId: null });
      return;
    }
    if (onSpawn && child.pid) onSpawn(child.pid);
    const col = createEventCollector();
    let buf = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        const rec = col.push(ev);
        if (rec && onEvent) onEvent(rec);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { stderr += d; });
    if (viaStdin) {
      child.stdin.write(JSON.stringify({ event: "user", message: { content: opts.prompt } }) + "\n");
      child.stdin.end();
    }
    // agy enforces --print-timeout itself; this is a backstop in case it hangs.
    const backstop = opts.timeoutSec ? setTimeout(() => { timedOut = true; killTree(child.pid); }, (opts.timeoutSec + 30) * 1000) : null;
    child.on("error", (e) => {
      if (backstop) clearTimeout(backstop);
      resolve({ exitCode: null, spawnError: e.message, stderr, ...col.state, tools: col.state.tools });
    });
    child.on("close", (code) => {
      if (backstop) clearTimeout(backstop);
      if (buf.trim()) { try { col.push(JSON.parse(buf.trim())); } catch {} }
      resolve({ exitCode: code, timedOut: timedOut || code === 3, stderr, init: col.state.init, result: col.state.result,
        tools: col.state.tools, text: col.state.text, conversationId: col.state.conversationId });
    });
  });
}

/** Run with retries for the known transient Windows failures. */
export async function runAgy(exe, opts, hooks = {}, { retries = 2, delays = [2000, 5000] } = {}) {
  let last;
  for (let attempt = 0; attempt <= retries; attempt++) {
    last = await runAgyOnce(exe, opts, hooks);
    const errText = `${last.result?.error || ""}\n${last.stderr || ""}`;
    if (!isTransientError(errText) || attempt === retries) break;
    hooks.onEvent?.({ kind: "retry", attempt: attempt + 1, reason: errText.trim().split("\n")[0] });
    await new Promise((r) => setTimeout(r, delays[attempt] ?? 5000));
  }
  return last;
}

export function killTree(pid) {
  if (!pid) return;
  try {
    if (IS_WIN) spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true, stdio: "ignore" });
    else {
      try { process.kill(-pid, "SIGTERM"); } catch { process.kill(pid, "SIGTERM"); }
    }
  } catch {}
}
