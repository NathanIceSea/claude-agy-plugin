#!/usr/bin/env node
// A stand-in for the agy CLI used by the test suite (CC_AGY_BIN may point at a .mjs file).
// It records every invocation to $FAKE_AGY_LOG (one JSON object per line), maintains a
// lightweight fake conversation store in $FAKE_AGY_CONVS, and answers according to
// $FAKE_AGY_SCENARIO:
//   ok                plain answer
//   review            structured review output
//   softdeny          first run: empty answer + denied_actions; a --conversation run then answers
//   softdeny-fail     first run: empty answer + denied_actions; resume fails with exit 1 / no result
//   slow              answers after a short delay (detached jobs)
//   hang              waits 30s without finishing (cancel tests)
//   timeout           exits with code 3 after emitting partial text + result
//   timeout-no-result exits with code 3 after emitting streamed text_delta and NO result event
//   epipe             exits immediately with code 1 without reading stdin
//   probe-ok          runs run_command with output CC_AGY_SANDBOX_OK
//   probe-fake        replies CC_AGY_SANDBOX_OK without running run_command
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const scenario = process.env.FAKE_AGY_SCENARIO || "ok";
const record = (obj) => { if (process.env.FAKE_AGY_LOG) appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify(obj) + "\n"); };

const convsPath = process.env.FAKE_AGY_CONVS;
const loadConvs = () => {
  if (!convsPath || !existsSync(convsPath)) return {};
  try { return JSON.parse(readFileSync(convsPath, "utf8")); } catch { return {}; }
};
const saveConvs = (m) => { if (convsPath) writeFileSync(convsPath, JSON.stringify(m, null, 2)); };
const fmtDate = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

if (args[0] === "--version") {
  record({ args });
  if (process.env.FAKE_AGY_VERSION_FAIL === "1") { console.error("version failed"); process.exit(1); }
  if (process.env.FAKE_AGY_VERSION_FAIL === "unknown") { console.log("new version layout"); process.exit(0); }
  const updated = process.env.FAKE_AGY_STATE && process.env.FAKE_AGY_STATE + ".version";
  console.log(updated && existsSync(updated) ? readFileSync(updated, "utf8") : process.env.FAKE_AGY_VERSION || "1.5.23");
  process.exit(0);
}

if (args[0] === "models") {
  record({ args });
  if (process.env.FAKE_AGY_MODELS_FAIL === "1") {
    process.stderr.write("error: authentication required\n");
    process.exit(1);
  }
  // FAKE_AGY_MODELS_FAIL=unknown: succeeds with a layout the plugin does not recognize.
  if (process.env.FAKE_AGY_MODELS_FAIL === "unknown") { console.log("MODELS\n  (new layout)"); process.exit(0); }
  process.stderr.write("Fetching available models...\n");
  console.log([
    "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
    "gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)",
    "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
    "gemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)",
    "claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)",
  ].join("\n"));
  process.exit(0);
}

if (args[0] === "conversations") {
  record({ args });
  if (args[1] === "list") {
    if (process.env.FAKE_AGY_LIST_FAIL === "1") { process.stderr.write("list failed\n"); process.exit(1); }
    // FAKE_AGY_LIST_FORMAT: "unknown" prints an unrecognized layout; "badtime" prints rows
    // whose time column has an unknown format.
    const format = process.env.FAKE_AGY_LIST_FORMAT || "";
    if (format === "unknown") { console.log("Conversations: (new layout)\n  something unexpected"); process.exit(0); }
    const m = loadConvs();
    const entries = Object.values(m);
    if (!entries.length) { console.log("No saved conversations found."); process.exit(0); }
    // agy's layout since 1.5.22: a summary line, a blank line, the header, then the rows.
    console.log(`Saved conversations: ${entries.length} (total ${(entries.length * 0.5).toFixed(1)} MB)\n`);
    console.log("ID                                    SIZE      MODIFIED          STATUS  TITLE");
    for (const c of entries) {
      const when = format === "badtime" ? "3 days ago" : fmtDate(c.modifiedAt);
      console.log(`${c.id}  ${c.size || "512.0 KB"}  ${when}  idle    ${c.title || "test"}`);
    }
    process.exit(0);
  }
  if (args[1] === "clean") {
    // Like agy: one unknown id rejects the whole command before anything is deleted.
    // FAKE_AGY_CLEAN_FAIL=1 fails without deleting; =partial deletes the first id, then fails.
    const m = loadConvs();
    const ids = args.slice(2).filter((a) => !a.startsWith("-")).map((a) => a.toLowerCase());
    const unknown = ids.find((id) => !m[id]);
    if (unknown) { process.stderr.write(`Error: conversation "${unknown}" not found\n`); process.exit(1); }
    if (process.env.FAKE_AGY_CLEAN_FAIL === "1") { process.stderr.write("clean failed\n"); process.exit(1); }
    if (process.env.FAKE_AGY_CLEAN_FAIL === "partial") {
      delete m[ids[0]];
      saveConvs(m);
      process.stderr.write("clean failed after the first conversation\n");
      process.exit(1);
    }
    for (const id of ids) delete m[id];
    saveConvs(m);
    console.log("ok");
    process.exit(0);
  }
  console.log("ok");
  process.exit(0);
}

if (args[0] === "changelog" || args[0] === "update") {
  record({ args });
  if (args[0] === "update" && process.env.FAKE_AGY_UPDATE_FAIL === "1") {
    process.stderr.write("update network error\n");
    process.exit(1);
  }
  if (args[0] === "update" && process.env.FAKE_AGY_VERSION_ON_UPDATE) {
    writeFileSync(process.env.FAKE_AGY_STATE + ".version", process.env.FAKE_AGY_VERSION_ON_UPDATE);
  }
  if (args[0] === "changelog") {
    console.log("FAKE_CHANGELOG");
    process.exit(process.env.FAKE_AGY_CHANGELOG_FAIL === "1" ? 1 : 0);
  }
  process.exit(0);
}

if (scenario === "epipe") {
  process.stderr.write("fatal: rejected before reading stdin\n");
  process.exit(1);
}

const get = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
let prompt = get("-p");
let viaStdin = false;
if (args.includes("-p=")) {
  viaStdin = true;
  if (scenario !== "ignore-stdin") {
    const line = readFileSync(0, "utf8").trim().split(/\r?\n/)[0];
    prompt = JSON.parse(line).message.content;
  }
}
const settingsPath = get("--settings");
const settings = settingsPath ? JSON.parse(readFileSync(settingsPath, "utf8")) : null;
const conversation = get("--conversation");

let count = 0;
const counter = process.env.FAKE_AGY_STATE;
if (counter) {
  count = existsSync(counter) ? Number(readFileSync(counter, "utf8")) || 0 : 0;
  writeFileSync(counter, String(count + 1));
}
record({ args, prompt, viaStdin, settings, cwd: process.cwd(), count, pid: process.pid });

const defaultConv = process.env.FAKE_AGY_CONV_ID
  || (process.env.FAKE_AGY_UNIQUE_CONV === "1"
    ? `${String(count + 1).padStart(8, "0")}-2222-3333-4444-555555555555`
    : "11111111-2222-3333-4444-555555555555");
const conv = conversation || defaultConv;
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const result = (r) => emit({ event: "result", result: { conversation_id: conv, status: "SUCCESS", response: "", duration_seconds: 1, num_turns: 1, ...r } });

if (convsPath && scenario !== "startup-error") {
  const m = loadConvs();
  const title = String(prompt || "").split(/\r?\n/)[0].slice(0, 60);
  m[conv.toLowerCase()] = { id: conv.toLowerCase(), size: "512.0 KB", modifiedAt: Date.now(), title };
  saveConvs(m);
}

emit({ event: "init", conversation_id: conv, init: { ...(process.env.FAKE_AGY_REPORTED_MODEL || get("--model") ? { model: process.env.FAKE_AGY_REPORTED_MODEL || get("--model") } : {}), cwd: process.cwd(), tools: [], permission_mode: settings?.toolPermission || "request-review" } });

if (scenario === "probe-ok") {
  emit({ event: "step_update", step_update: { conversation_id: conv, step_index: 1, state: "DONE", step_type: "tool", tool_info: { name: "run_command", output: "CC_AGY_SANDBOX_OK\n" } } });
} else {
  emit({ event: "step_update", step_update: { conversation_id: conv, step_index: 1, state: "DONE", step_type: "tool", tool_info: { name: "read_file", parameters: { Path: "x" } } } });
}

const finish = () => {
  if (scenario === "structured-denied") {
    result({ structured_output: { summary: "Completed.", findings: [] }, denied_actions: [{ action: "command", display_name: "Bash" }] });
  } else if (scenario === "partial-error") {
    emit({ event: "step_update", step_update: { step_type: "agent_response", text_delta: "PARTIAL_TEXT" } });
    result({ status: "ERROR", error: "connection closed" });
    process.exit(1);
  } else if (scenario === "whitespace-response") {
    emit({ event: "step_update", step_update: { step_type: "agent_response", text_delta: " STREAMED_ANSWER\n" } });
    result({ response: " \n\t", denied_actions: [{ action: "command", display_name: "Bash" }] });
  } else if (scenario === "review") {
    result({ response: "{}", structured_output: { summary: "Small change.", verdict: "needs-changes", findings: [
      { severity: "minor", category: "style", file: "a.js", line: 3, title: "Inconsistent naming", detail: "Uses snake_case.", suggestion: "Use camelCase." },
      { severity: "critical", category: "correctness", file: "a.js", line: 1, title: "Wrong operator", detail: "Subtracts.", suggestion: "Add." },
    ] } });
  } else if (["softdeny", "softdeny-cancel"].includes(scenario) && !conversation) {
    if (scenario === "softdeny-cancel") writeFileSync(join(dirname(settingsPath), "cancel.request"), "cancelled");
    result({ response: "", denied_actions: [{ action: "command", display_name: "Bash" }] });
  } else if (scenario === "softdeny") {
    result({ response: "RESUMED_ANSWER" });
  } else if (scenario === "softdeny-fail" && !conversation) {
    result({ response: "", denied_actions: [{ action: "command", display_name: "Bash" }] });
  } else if (scenario === "softdeny-fail") {
    process.stderr.write("resume failed\n");
    process.exit(1);
  } else if (scenario === "startup-error") {
    process.stderr.write("error: backend returned an empty conversation id\n");
    emit({ event: "result", result: { conversation_id: "", status: "ERROR", response: "", error: "backend returned an empty conversation id" } });
    process.exit(1);
  } else if (scenario === "startup-warning") {
    process.stderr.write("backend returned an empty conversation id\n");
    result({ response: "FAKE_ANSWER" });
  } else if (scenario === "timeout") {
    emit({ event: "step_update", step_update: { conversation_id: conv, step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: "PARTIAL" } });
    result({ response: "PARTIAL", status: "SUCCESS" });
    process.exit(3);
  } else if (scenario === "timeout-no-result") {
    emit({ event: "step_update", step_update: { conversation_id: conv, step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: "PARTIAL_STREAM" } });
    process.exit(3);
  } else if (scenario === "probe-ok" || scenario === "probe-fake") {
    result({ response: "CC_AGY_SANDBOX_OK" });
  } else {
    result({ response: "FAKE_ANSWER" });
  }
  process.exit(0);
};

if (scenario === "ignore-term") {
  process.on("SIGTERM", () => record({ signal: "SIGTERM" }));
  record({ ready: process.pid });
}
if (scenario === "stop-tree" || scenario === "pipe-holder") {
  const detached = scenario === "pipe-holder";
  const descendant = spawn(process.execPath, ["-e",
    "process.on('SIGTERM', () => {}); console.log('READY'); setTimeout(() => {}, 20000);"],
  { stdio: ["ignore", "pipe", "inherit"], detached, windowsHide: true });
  descendant.stdout.once("data", () => {
    record({ descendant: descendant.pid });
    if (detached) finish();
  });
}
if (scenario === "slow") setTimeout(finish, 1200);
else if (["hang", "ignore-stdin", "ignore-term", "stop-tree"].includes(scenario)) setTimeout(finish, 30000);
else if (scenario !== "pipe-holder") finish();
