// End-to-end runs of the companion against the fake agy (tests/fixtures/fake-agy.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeProjectDir } from "../plugins/agy/scripts/lib/transcript.mjs";
import { fakeEnv, inputFile, makeRepo, readFakeLog, runCompanion, tempDir, writeFiles } from "./helpers.mjs";

const runs = (log) => readFakeLog(log).filter((r) => r.prompt !== undefined);

test("ask: read-level settings, policy first, request last, answer and footer", async () => {
  const repo = makeRepo({ "a.js": "1\n", ".gitignore": ".env\n" });
  writeFiles(repo, { ".env": "SECRET=1\n" });
  const { env, log } = fakeEnv();
  const input = inputFile(tempDir(), "--model gemini-4-hydrogen-low What does a.js do?");
  const r = await runCompanion(["ask", "--input", input], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  assert.ok(!existsSync(input), "the input file is deleted");
  assert.match(r.stdout, /FAKE_ANSWER/);
  assert.match(r.stdout, /\[agy\] model gemini-4-hydrogen-low · level read · conversation 11111111-2222-3333-4444-555555555555 · job \d{8}-\d{6}-[a-z0-9]{4}/);
  const [call] = runs(log);
  assert.match(call.prompt, /^SESSION POLICY/);
  assert.ok(call.prompt.trimEnd().endsWith("What does a.js do?"));
  assert.match(call.prompt, /secret files[^\n]*\.env/);
  assert.equal(call.settings.toolPermission, "proceed-in-sandbox");
  assert.ok(call.settings.permissions.deny.includes("write_file(*)"));
  assert.ok(call.settings.permissions.deny.some((d) => d.startsWith("read_file(") && d.endsWith(".env)")));
  assert.ok(call.args.includes("--disable-slash-commands"));
  assert.equal(call.args[call.args.indexOf("--model") + 1], "gemini-4-hydrogen-low");
});

test("rescue defaults to write, --read and --auto change the level, aliases resolve", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv();
  await runCompanion(["rescue", "--input", inputFile(tempDir(), "fix it")], { cwd: repo, env });
  await runCompanion(["rescue", "--input", inputFile(tempDir(), "--read fix it")], { cwd: repo, env });
  await runCompanion(["rescue", "--input", inputFile(tempDir(), "--auto --model hydrogen --effort xhigh fix it")], { cwd: repo, env });
  const [w, rd, au] = runs(log);
  assert.equal(w.settings.agentMode, "accept-edits");
  assert.match(w.prompt, /Access level: WRITE/);
  assert.equal(rd.settings.agentMode, "");
  assert.equal(au.settings.agentMode, "auto");
  // The fake list has no xhigh tier for hydrogen, so the family slug goes out with --effort.
  assert.equal(au.args[au.args.indexOf("--model") + 1], "gemini-4-hydrogen");
  assert.equal(au.args[au.args.indexOf("--effort") + 1], "xhigh");
});

test("without --model the footer names agy's default, from agy's settings when set", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const settings = join(tempDir(), "settings.json");
  writeFileSync(settings, JSON.stringify({ model: "Gemini 4 Hydrogen (Low)" }));
  const withSetting = fakeEnv({ AGY_SETTINGS: settings });
  const a = await runCompanion(["ask", "--input", inputFile(tempDir(), "hi")], { cwd: repo, env: withSetting.env });
  assert.match(a.stdout, /\[agy\] model agy default \(Gemini 4 Hydrogen \(Low\)\) · level read/);
  const without = fakeEnv({ AGY_SETTINGS: join(tempDir(), "missing.json") });
  const b = await runCompanion(["ask", "--input", inputFile(tempDir(), "hi")], { cwd: repo, env: without.env });
  assert.match(b.stdout, /\[agy\] model agy default · level read/);
  assert.ok(!runs(without.log)[0].args.includes("--model"));
});

test("auto is refused without a sandbox; read then denies all commands", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv({ AGY_CC_SANDBOX: "0" });
  const r = await runCompanion(["rescue", "--input", inputFile(tempDir(), "--auto fix")], { cwd: repo, env });
  assert.equal(r.code, 2);
  assert.match(r.stdout, /needs agy's terminal sandbox/);
  await runCompanion(["ask", "--input", inputFile(tempDir(), "hi")], { cwd: repo, env });
  const [call] = runs(log);
  assert.ok(call.settings.permissions.deny.includes("command(*)"));
  assert.match(call.prompt, /Terminal commands are disabled/);
});

test("review: diff in the prompt, schema requested, structured findings rendered", async () => {
  const repo = makeRepo({ "a.js": "export const add = (a, b) => a - b;\n" });
  writeFiles(repo, { "a.js": "export const add = (a, b) => a + b;\n" });
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: "review" });
  const r = await runCompanion(["review", "--input", inputFile(tempDir(), "naming")], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  assert.ok(r.stdout.indexOf("Wrong operator") < r.stdout.indexOf("Inconsistent naming"), "critical first");
  assert.match(r.stdout, /\*\*Verdict:\*\* needs-changes/);
  const [call] = runs(log);
  assert.match(call.prompt, /```diff[\s\S]*\+export const add = \(a, b\) => a \+ b;/);
  assert.match(call.prompt, /Focus on: naming/);
  assert.ok(call.args.includes("--json-schema"));
});

test("review with nothing to review does not call agy", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv();
  const r = await runCompanion(["review", "--input", inputFile(tempDir(), "")], { cwd: repo, env });
  assert.equal(r.code, 2);
  assert.match(r.stdout, /Nothing to review/);
  assert.equal(runs(log).length, 0);
});

test("soft-denied run is resumed once and the footer says so", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: "softdeny" });
  const r = await runCompanion(["ask", "--input", inputFile(tempDir(), "list the files")], { cwd: repo, env });
  assert.match(r.stdout, /RESUMED_ANSWER/);
  assert.match(r.stdout, /blocked by policy: Bash/);
  assert.match(r.stdout, /resumed the conversation once/);
  const calls = runs(log);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].args.includes("--conversation"));
  assert.match(calls[1].prompt, /^SESSION POLICY[\s\S]*was blocked by the session policy/);
});

test("transient Windows error is retried", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: "transient" });
  const r = await runCompanion(["ask", "--input", inputFile(tempDir(), "hi")], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /FAKE_ANSWER/);
  assert.equal(runs(log).length, 2);
});

test("a print timeout is reported, not passed off as complete", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env } = fakeEnv({ FAKE_AGY_SCENARIO: "timeout" });
  const r = await runCompanion(["ask", "--input", inputFile(tempDir(), "--timeout 60 big question")], { cwd: repo, env });
  assert.equal(r.code, 1);
  assert.match(r.stdout, /PARTIAL/);
  assert.match(r.stdout, /time limit/);
});

test("--resume continues the latest conversation with a repeated policy", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv();
  await runCompanion(["plan", "--input", inputFile(tempDir(), "Goal: add caching.")], { cwd: repo, env });
  await runCompanion(["plan", "--input", inputFile(tempDir(), "--resume What about invalidation?")], { cwd: repo, env });
  const [first, second] = runs(log);
  assert.match(first.prompt, /## Problem brief\nGoal: add caching\./);
  assert.equal(second.args[second.args.indexOf("--conversation") + 1], "11111111-2222-3333-4444-555555555555");
  assert.match(second.prompt, /^SESSION POLICY[\s\S]*## Request\nWhat about invalidation\?$/);
  assert.doesNotMatch(second.prompt, /## Role/);
});

test("background job: status, wait, result", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env } = fakeEnv({ FAKE_AGY_SCENARIO: "slow" });
  const start = await runCompanion(["research", "--input", inputFile(tempDir(), "--background what is X?")], { cwd: repo, env });
  const id = /Started background job (\S+)/.exec(start.stdout)?.[1];
  assert.ok(id, start.stdout);
  const waited = await runCompanion(["status", id, "--wait"], { cwd: repo, env });
  assert.match(waited.stdout, new RegExp(`${id}\\s+research\\s+level read\\s+done`));
  const res = await runCompanion(["result", id], { cwd: repo, env });
  assert.match(res.stdout, /FAKE_ANSWER/);
  const list = await runCompanion(["status"], { cwd: repo, env });
  assert.match(list.stdout, new RegExp(id));
});

test("transfer: transcript copy added as a directory, continue command printed", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const cfg = tempDir();
  const projDir = join(cfg, "projects", encodeProjectDir(repo));
  mkdirSync(projDir, { recursive: true });
  writeFileSync(join(projDir, "session-1.jsonl"), '{"type":"user"}\n');
  const { env, log } = fakeEnv({ CLAUDE_CONFIG_DIR: cfg });
  const r = await runCompanion(["transfer", "--input", inputFile(tempDir(), "Goal: finish the parser.")], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /agy --conversation 11111111-2222-3333-4444-555555555555 --add-dir "/);
  const [call] = runs(log);
  const dir = call.args[call.args.indexOf("--add-dir") + 1];
  assert.ok(existsSync(join(dir, "session-1.jsonl")), "the transcript was copied");
  assert.match(call.prompt, /## Handoff brief\nGoal: finish the parser\./);
  assert.match(call.prompt, /Access level: READ-ONLY/);
});

test("models, model default and cleanup dry run", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv();
  const m = await runCompanion(["models"], { cwd: repo, env });
  assert.match(m.stdout, /gemini-4-hydrogen-medium\s+Gemini 4 Hydrogen \(Medium\)\s+alias: hydrogen/);
  const set = await runCompanion(["model", "hydrogen", "--effort", "high"], { cwd: repo, env });
  assert.match(set.stdout, /currently gemini-4-hydrogen-high/);
  await runCompanion(["ask", "--input", inputFile(tempDir(), "hi")], { cwd: repo, env });
  const call = runs(log).at(-1);
  assert.equal(call.args[call.args.indexOf("--model") + 1], "gemini-4-hydrogen-high");
  const dry = await runCompanion(["cleanup", "--all", "--dry-run"], { cwd: repo, env });
  assert.match(dry.stdout, /Would delete 1 agy conversation/);
  const done = await runCompanion(["cleanup", "--all"], { cwd: repo, env });
  assert.match(done.stdout, /Done\./);
  assert.ok(readFakeLog(log).some((e) => e.args && e.args[0] === "conversations" && e.args.includes("--yes")));
  const again = await runCompanion(["cleanup", "--all", "--dry-run"], { cwd: repo, env });
  assert.match(again.stdout, /No plugin-created agy conversations match/);
});

test("setup reports agy, sign-in and sandbox without spending quota", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv();
  const r = await runCompanion(["setup"], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /agy version: 1\.5\.19/);
  assert.match(r.stdout, /sign-in: OK \(5 models available; a list this short/);
  assert.match(r.stdout, /sandbox: available \(env/);
  assert.equal(runs(log).length, 0);
});
