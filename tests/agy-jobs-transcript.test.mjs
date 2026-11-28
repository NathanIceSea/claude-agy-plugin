import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ARGV_PROMPT_LIMIT, buildArgs, createEventCollector, isTransientError } from "../plugins/agy/scripts/lib/agy.mjs";
import { JOB_ID_RE, createJob, latestConversationJob, listJobs, newJobId, pruneJobs, readJob, updateJob } from "../plugins/agy/scripts/lib/jobs.mjs";
import { encodeProjectDir, findLatestTranscript, validateSource } from "../plugins/agy/scripts/lib/transcript.mjs";
import { tempDir } from "./helpers.mjs";

test("buildArgs: short prompts on argv, long ones via stdin; flags in place", () => {
  const short = buildArgs({ prompt: "hi", settingsPath: "/s.json", model: "m", effort: "low", conversation: "c", addDirs: ["/d"], timeoutSec: 540, jsonSchemaPath: "/x.json" });
  assert.deepEqual(short.args.slice(0, 2), ["-p", "hi"]);
  assert.equal(short.viaStdin, false);
  for (const pair of [["--output-format", "stream-json"], ["--settings", "/s.json"], ["--print-timeout", "540s"], ["--model", "m"], ["--effort", "low"], ["--conversation", "c"], ["--add-dir", "/d"], ["--json-schema", "/x.json"]]) {
    const i = short.args.indexOf(pair[0]);
    assert.ok(i >= 0 && short.args[i + 1] === pair[1], pair[0]);
  }
  assert.ok(short.args.includes("--disable-slash-commands"));
  const long = buildArgs({ prompt: "x".repeat(ARGV_PROMPT_LIMIT + 1), settingsPath: "/s.json" });
  assert.deepEqual(long.args.slice(0, 3), ["-p=", "--input-format", "stream-json"]);
  assert.equal(long.viaStdin, true);
  assert.ok(!long.args.includes("--model"));
});

test("event collector: init, tools, text, result, denied actions", () => {
  const c = createEventCollector();
  c.push({ event: "init", conversation_id: "c1", init: { model: "gemini-4-hydrogen-medium" } });
  c.push({ event: "step_update", step_update: { conversation_id: "c1", step_type: "tool", state: "ACTIVE", tool_info: { name: "run_command" } } });
  const rec = c.push({ event: "step_update", step_update: { conversation_id: "c1", step_type: "tool", state: "ERROR", tool_info: { name: "run_command", error: { message: "denied" } } } });
  c.push({ event: "step_update", step_update: { step_type: "agent_response", state: "ACTIVE", text_delta: "Hel" } });
  c.push({ event: "step_update", step_update: { step_type: "agent_response", state: "DONE", text_delta: "lo" } });
  c.push({ event: "result", result: { conversation_id: "c1", status: "SUCCESS", response: "", denied_actions: [{ action: "command", display_name: "Bash" }] } });
  assert.equal(rec.kind, "tool");
  assert.equal(c.state.init.model, "gemini-4-hydrogen-medium");
  assert.equal(c.state.tools.length, 1, "ACTIVE steps are not recorded");
  assert.equal(c.state.tools[0].error, "denied");
  assert.equal(c.state.text, "Hello");
  assert.equal(c.state.conversationId, "c1");
  assert.equal(c.state.result.denied_actions[0].display_name, "Bash");
});

test("transient errors", () => {
  assert.ok(isTransientError("backend returned an empty conversation id"));
  assert.ok(isTransientError("its database was initialized by another opener"));
  assert.ok(!isTransientError("authentication required"));
});

test("job records", () => {
  process.env.AGY_CC_HOME = tempDir();
  const root = tempDir();
  const id = newJobId();
  assert.match(id, JOB_ID_RE);
  createJob(root, { id, kind: "ask", level: "read", status: "queued" });
  updateJob(root, id, { status: "done", conversationId: "c1" });
  assert.equal(readJob(root, id).status, "done");
  assert.equal(readJob(root, "../../etc"), null, "ids are validated");
  assert.equal(latestConversationJob(root).conversationId, "c1");
  for (let i = 0; i < 5; i++) {
    const jid = `20260101-00000${i}-aaa${i}`;
    createJob(root, { id: jid, kind: "ask", level: "read", status: "done", createdAt: `2026-01-01T00:00:0${i}Z` });
  }
  createJob(root, { id: "20250101-000000-runn", kind: "rescue", level: "write", status: "running", createdAt: "2025-01-01T00:00:00Z" });
  pruneJobs(root, 3);
  const left = listJobs(root);
  assert.ok(left.some((j) => j.id === "20250101-000000-runn"), "active jobs are kept");
  assert.equal(left.filter((j) => j.status !== "running").length, 3);
  delete process.env.AGY_CC_HOME;
});

test("transcript location", () => {
  const cfg = tempDir();
  process.env.CLAUDE_CONFIG_DIR = cfg;
  const project = tempDir();
  const enc = encodeProjectDir(project);
  assert.match(enc, /^[A-Za-z0-9-]+$/);
  const dir = join(cfg, "projects", enc);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "old.jsonl"), "{}\n");
  writeFileSync(join(dir, "new.jsonl"), "{}\n");
  const t = Date.now() / 1000;
  utimesSync(join(dir, "old.jsonl"), t - 100, t - 100);
  utimesSync(join(dir, "new.jsonl"), t, t);
  assert.equal(findLatestTranscript([project]), join(dir, "new.jsonl"));
  assert.equal(findLatestTranscript([tempDir()]), null);
  assert.equal(validateSource(join(dir, "old.jsonl")), join(dir, "old.jsonl"));
  const outside = join(tempDir(), "x.jsonl");
  writeFileSync(outside, "{}\n");
  assert.throws(() => validateSource(outside), /must be inside/);
  delete process.env.CLAUDE_CONFIG_DIR;
});
