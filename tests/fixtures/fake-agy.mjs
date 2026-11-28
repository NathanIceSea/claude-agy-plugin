#!/usr/bin/env node
// A stand-in for the agy CLI used by the test suite (AGY_BIN may point at a .mjs file).
// It records every invocation to $FAKE_AGY_LOG (one JSON object per line) and answers
// according to $FAKE_AGY_SCENARIO:
//   ok        plain answer
//   review    structured review output
//   softdeny  first run: empty answer + denied_actions; a --conversation run then answers
//   transient first run fails with "empty conversation id"; later runs answer
//   slow      answers after a short delay (background jobs)
//   timeout   exits with code 3 (print timeout) after a partial answer
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const scenario = process.env.FAKE_AGY_SCENARIO || "ok";
const record = (obj) => { if (process.env.FAKE_AGY_LOG) appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify(obj) + "\n"); };

if (args[0] === "--version") { console.log("1.5.19"); process.exit(0); }
if (args[0] === "models") {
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
if (args[0] === "conversations") { record({ args }); console.log("ok"); process.exit(0); }
if (args[0] === "changelog" || args[0] === "update") { record({ args }); process.exit(0); }

const get = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
let prompt = get("-p");
let viaStdin = false;
if (args.includes("-p=")) {
  viaStdin = true;
  const line = readFileSync(0, "utf8").trim().split(/\r?\n/)[0];
  prompt = JSON.parse(line).message.content;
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
record({ args, prompt, viaStdin, settings, cwd: process.cwd(), count });

const conv = conversation || "11111111-2222-3333-4444-555555555555";
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const result = (r) => emit({ event: "result", result: { conversation_id: conv, status: "SUCCESS", response: "", duration_seconds: 1, num_turns: 1, ...r } });

// Like the real agy, init carries a model only when --model was given.
emit({ event: "init", conversation_id: conv, init: { ...(get("--model") ? { model: get("--model") } : {}), cwd: process.cwd(), tools: [], permission_mode: settings?.toolPermission || "request-review" } });
emit({ event: "step_update", step_update: { conversation_id: conv, step_index: 1, state: "DONE", step_type: "tool", tool_info: { name: "read_file", parameters: { Path: "x" } } } });

const finish = () => {
  if (scenario === "review") {
    result({ response: "{}", structured_output: { summary: "Small change.", verdict: "needs-changes", findings: [
      { severity: "minor", category: "style", file: "a.js", line: 3, title: "Inconsistent naming", detail: "Uses snake_case.", suggestion: "Use camelCase." },
      { severity: "critical", category: "correctness", file: "a.js", line: 1, title: "Wrong operator", detail: "Subtracts.", suggestion: "Add." },
    ] } });
  } else if (scenario === "softdeny" && !conversation) {
    result({ response: "", denied_actions: [{ action: "command", display_name: "Bash" }] });
  } else if (scenario === "softdeny") {
    result({ response: "RESUMED_ANSWER" });
  } else if (scenario === "transient" && count === 0) {
    process.stderr.write("error: backend returned an empty conversation id\n");
    emit({ event: "result", result: { conversation_id: "", status: "ERROR", response: "", error: "backend returned an empty conversation id" } });
    process.exit(1);
  } else if (scenario === "timeout") {
    emit({ event: "step_update", step_update: { conversation_id: conv, step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: "PARTIAL" } });
    result({ response: "PARTIAL", status: "SUCCESS" });
    process.exit(3);
  } else {
    result({ response: "FAKE_ANSWER" });
  }
  process.exit(0);
};
if (scenario === "slow") setTimeout(finish, 1500);
else finish();
