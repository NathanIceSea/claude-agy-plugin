// End-to-end runs of the companion against the fake agy (tests/fixtures/fake-agy.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createJob, updateJob } from "../plugins/agy/scripts/lib/jobs.mjs";
import { COMPANION, fakeEnv, gitSync, inputFile, makeRepo, readFakeLog, runCompanion, tempDir, writeFiles } from "./helpers.mjs";

const runs = (log) => readFakeLog(log).filter((r) => r.prompt !== undefined);

test("ask: label line, read-level settings, policy first, request last, answer and footer", async () => {
  const repo = makeRepo({ "a.js": "1\n", ".gitignore": ".env\n" });
  writeFiles(repo, { ".env": "SECRET=1\n" });
  const { env, log } = fakeEnv();
  const input = inputFile(tempDir(), "--model gemini-4-hydrogen-low What does a.js do?");
  const r = await runCompanion(["ask", "--input", input], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  assert.ok(!existsSync(input), "the input file is deleted");
  assert.match(r.stdout, /FAKE_ANSWER/);
  assert.match(r.stdout, /^\[agy\] starting ask · model gemini-4-hydrogen-low · effort low · level read\n/, "model and effort are printed before agy runs");
  assert.match(r.stdout, /\[agy\] model gemini-4-hydrogen-low · effort low · level read · conversation 11111111-2222-3333-4444-555555555555 · job \d{8}-\d{6}-[a-z0-9]{4}/);
  const [call] = runs(log);
  assert.match(call.prompt, /^\[agy-cc ask\] What does a\.js do\?\n\nSESSION POLICY/);
  assert.ok(call.prompt.trimEnd().endsWith("What does a.js do?"));
  assert.match(call.prompt, /Files matching \.env.*are off-limits in this run/);
  assert.equal(call.settings.toolPermission, "proceed-in-sandbox");
  assert.ok(call.settings.permissions.deny.includes("write_file(*)"));
  assert.ok(call.settings.permissions.deny.includes("mcp(*)"));
  assert.ok(call.settings.permissions.deny.some((d) => d.startsWith("read_file(") && d.endsWith(".env)")));
  assert.ok(call.args.includes("--disable-slash-commands"));
  assert.equal(call.args[call.args.indexOf("--model") + 1], "gemini-4-hydrogen-low");
});

test("rescue defaults to write, --read and --auto change the level, aliases resolve, auto allows local git", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv();
  await runCompanion(["rescue", "--input", inputFile(tempDir(), "fix it")], { cwd: repo, env });
  await runCompanion(["rescue", "--input", inputFile(tempDir(), "--read fix it")], { cwd: repo, env });
  await runCompanion(["rescue", "--input", inputFile(tempDir(), "--auto --model hydrogen --effort xhigh fix it")], { cwd: repo, env });
  const [w, rd, au] = runs(log);
  assert.equal(w.settings.agentMode, "accept-edits");
  assert.ok(w.settings.permissions.deny.includes("command(git commit)"));
  assert.ok(w.settings.permissions.deny.some((d) => d.startsWith("write_file(") && d.endsWith(".git)")));
  assert.match(w.prompt, /Access level: WRITE/);
  assert.equal(rd.settings.agentMode, "");
  assert.equal(au.settings.agentMode, "auto");
  assert.ok(!au.settings.permissions.deny.includes("command(git commit)"), "auto allows local git");
  assert.ok(au.settings.permissions.deny.includes("command(git push)"), "auto still blocks push");
  assert.equal(au.args[au.args.indexOf("--model") + 1], "gemini-4-hydrogen");
  assert.equal(au.args[au.args.indexOf("--effort") + 1], "xhigh");
});

test("without --model the run names agy's current model and its effort, from agy's settings when set", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const settings = join(tempDir(), "settings.json");
  writeFileSync(settings, JSON.stringify({ model: "Gemini 4 Hydrogen (Low)" }));
  const withSetting = fakeEnv({ AGY_SETTINGS: settings });
  const a = await runCompanion(["ask", "--input", inputFile(tempDir(), "hi")], { cwd: repo, env: withSetting.env });
  assert.match(a.stdout, /^\[agy\] starting ask · model agy's current model \(Gemini 4 Hydrogen \(Low\)\) · effort low · level read/);
  assert.match(a.stdout, /\[agy\] model agy's current model \(Gemini 4 Hydrogen \(Low\)\) · effort low · level read · conversation/);
  const without = fakeEnv({ AGY_SETTINGS: join(tempDir(), "missing.json") });
  const b = await runCompanion(["ask", "--input", inputFile(tempDir(), "hi")], { cwd: repo, env: without.env });
  assert.match(b.stdout, /\[agy\] model agy's current model · effort default · level read · conversation/);
  assert.ok(!runs(without.log)[0].args.includes("--model"));
  const c = await runCompanion(["ask", "--input", inputFile(tempDir(), "--effort xhigh hi")], { cwd: repo, env: without.env });
  assert.match(c.stdout, /\[agy\] model agy's current model · effort xhigh · level read · conversation/);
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

test("review with sandbox: sends file list & git diff instructions, never embeds secret content, rejects --write", async () => {
  const repo = makeRepo({ "a.js": "export const add = (a, b) => a - b;\n", ".env": "TRACKED_SECRET=topsecret\n" });
  writeFiles(repo, { "a.js": "export const add = (a, b) => a + b;\n", ".env": "TRACKED_SECRET=leaked\n" });
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: "review" });

  const bad = await runCompanion(["review", "--input", inputFile(tempDir(), "--write")], { cwd: repo, env });
  assert.equal(bad.code, 2);
  assert.match(bad.stdout, /Unknown option --write/);

  const r = await runCompanion(["review", "--input", inputFile(tempDir(), "naming")], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  assert.ok(r.stdout.indexOf("Wrong operator") < r.stdout.indexOf("Inconsistent naming"), "critical first");
  assert.match(r.stdout, /\*\*Verdict:\*\* needs-changes/);
  assert.match(r.stdout, /1 secret path\(s\) in the review scope were omitted from the overview/);
  assert.doesNotMatch(r.stdout, /secret file\(s\) committed or staged in git/);
  const [call] = runs(log);
  assert.match(call.prompt, /Inspect the change yourself with read-only git commands: `git diff --cached`/);
  assert.match(call.prompt, /a\.js/);
  assert.doesNotMatch(call.prompt, /leaked|topsecret/);
  assert.match(call.prompt, /Focus on: naming/);
  assert.ok(call.args.includes("--json-schema"));
});

test("review without sandbox: collects bounded diff and omits secret filenames and contents from prompt", async () => {
  const repo = makeRepo({ "a.js": "export const add = (a, b) => a - b;\n", ".env": "TRACKED_SECRET=old\n" });
  writeFiles(repo, { "a.js": "export const add = (a, b) => a + b;\n", ".env": "TRACKED_SECRET=new-leaked\n", "credentials/acme.json": "CLIENT_SECRET=1\n" });
  const { env, log } = fakeEnv({ AGY_CC_SANDBOX: "0", FAKE_AGY_SCENARIO: "review" });
  const r = await runCompanion(["review", "--input", inputFile(tempDir(), "")], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  const [call] = runs(log);
  assert.match(call.prompt, /```diff[\s\S]*\+export const add = \(a, b\) => a \+ b;/);
  assert.match(call.prompt, /\(2 secret path\(s\) omitted\)/);
  assert.doesNotMatch(call.prompt, /TRACKED_SECRET|new-leaked|CLIENT_SECRET|acme\.json/);
});

test("review with nothing to review does not call agy", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv();
  const r = await runCompanion(["review", "--input", inputFile(tempDir(), "")], { cwd: repo, env });
  assert.equal(r.code, 2);
  assert.match(r.stdout, /Nothing to review/);
  assert.equal(runs(log).length, 0);
});

test("soft-denied run is resumed once; failed resume is reported as failure", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const okRun = fakeEnv({ FAKE_AGY_SCENARIO: "softdeny" });
  const r = await runCompanion(["ask", "--input", inputFile(tempDir(), "list the files")], { cwd: repo, env: okRun.env });
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /RESUMED_ANSWER/);
  assert.match(r.stdout, /blocked by policy: Bash/);
  assert.match(r.stdout, /resumed the conversation once/);
  const calls = runs(okRun.log);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].args.includes("--conversation"));
  assert.match(calls[1].prompt, /^SESSION POLICY[\s\S]*was blocked by the session policy/);

  const failRun = fakeEnv({ FAKE_AGY_SCENARIO: "softdeny-fail" });
  const rf = await runCompanion(["ask", "--input", inputFile(tempDir(), "list the files")], { cwd: repo, env: failRun.env });
  assert.equal(rf.code, 1, "failed resume does not return 0");
  assert.match(rf.stdout, /NO_RESULT|without a result/);
});

test("transient Windows error is retried", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: "transient" });
  const r = await runCompanion(["ask", "--input", inputFile(tempDir(), "hi")], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /FAKE_ANSWER/);
  assert.equal(runs(log).length, 2);
});

test("timeouts preserve partial streamed text even without a result event; without --timeout there is no time limit", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const t1 = fakeEnv({ FAKE_AGY_SCENARIO: "timeout" });
  const r1 = await runCompanion(["ask", "--input", inputFile(tempDir(), "--timeout 60 big question")], { cwd: repo, env: t1.env });
  assert.equal(r1.code, 1);
  assert.match(r1.stdout, /PARTIAL/);
  assert.match(r1.stdout, /time limit/);

  const t2 = fakeEnv({ FAKE_AGY_SCENARIO: "timeout-no-result" });
  const r2 = await runCompanion(["ask", "--input", inputFile(tempDir(), "--timeout 60 big question")], { cwd: repo, env: t2.env });
  assert.equal(r2.code, 1);
  assert.match(r2.stdout, /PARTIAL_STREAM/);
  assert.match(r2.stdout, /time limit/);

  // Exit code 3 without a time limit is an ordinary failure, reported with its exit code.
  const r3 = await runCompanion(["ask", "--input", inputFile(tempDir(), "big question")], { cwd: repo, env: t2.env });
  assert.equal(r3.code, 1);
  assert.match(r3.stdout, /agy finished without a result \(exit 3\)/);
  assert.doesNotMatch(r3.stdout, /time limit/);
  // A reported success with a non-zero exit keeps the answer but is recorded as failed.
  const r4 = await runCompanion(["ask", "--input", inputFile(tempDir(), "big question")], { cwd: repo, env: t1.env });
  assert.equal(r4.code, 1);
  assert.match(r4.stdout, /PARTIAL/);
  assert.match(r4.stdout, /agy reported success but exited with code 3, so the run is recorded as failed/);
  assert.doesNotMatch(r4.stdout, /time limit/);

  const plain = fakeEnv();
  const none = await runCompanion(["ask", "--input", inputFile(tempDir(), "hi")], { cwd: repo, env: plain.env });
  assert.equal(none.code, 0, none.stdout);
  const long = await runCompanion(["ask", "--input", inputFile(tempDir(), "--timeout 30000 hi")], { cwd: repo, env: plain.env });
  assert.equal(long.code, 0, "a long --timeout is accepted in an attached run");
  const [noLimit, withLimit] = runs(plain.log);
  assert.ok(!noLimit.args.includes("--print-timeout"), "without --timeout agy gets no time limit");
  const given = parseInt(withLimit.args[withLimit.args.indexOf("--print-timeout") + 1], 10);
  assert.ok(given > 29990 && given <= 30000, `agy gets the time left of --timeout (${given}s)`);

  const ok20 = await runCompanion(["ask", "--input", inputFile(tempDir(), "--timeout 20 hi")], { cwd: repo, env: fakeEnv().env });
  assert.equal(ok20.code, 0, "--timeout 20 starts and completes cleanly even after prep time");

  const badLow = await runCompanion(["ask", "--input", inputFile(tempDir(), "--timeout 5 hi")], { cwd: repo, env: t1.env });
  assert.equal(badLow.code, 2);
  assert.match(badLow.stdout, /at least 20/);
});

test("long prompt stdin EPIPE / early exit fails cleanly without crashing companion", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env } = fakeEnv({ FAKE_AGY_SCENARIO: "epipe" });
  const r = await runCompanion(["ask", "--input", inputFile(tempDir(), "x".repeat(20000))], { cwd: repo, env });
  assert.equal(r.code, 1);
  assert.match(r.stdout, /finished without a result|rejected before reading stdin/);
  assert.doesNotMatch(r.stdout, /agy companion error:/);
});

test("--resume continues the latest conversation; cross-command resume includes new role", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv();
  await runCompanion(["plan", "--input", inputFile(tempDir(), "Goal: add caching.")], { cwd: repo, env });
  await runCompanion(["plan", "--input", inputFile(tempDir(), "--resume What about invalidation?")], { cwd: repo, env });
  await runCompanion(["rescue", "--input", inputFile(tempDir(), "--resume Implement it.")], { cwd: repo, env });
  const [first, second, third] = runs(log);
  assert.match(first.prompt, /## Problem brief\nGoal: add caching\./);
  assert.equal(second.args[second.args.indexOf("--conversation") + 1], "11111111-2222-3333-4444-555555555555");
  assert.match(second.prompt, /^SESSION POLICY[\s\S]*## Request\nWhat about invalidation\?$/);
  assert.doesNotMatch(second.prompt, /## Role/);
  assert.match(third.prompt, /## Role\nYou are the implementer\./);
  assert.match(third.prompt, /replaces any session policy/);
});

test("detached job: status, wait, result, and cancel via control file (bare cancel refuses to cancel all)", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const slow = fakeEnv({ FAKE_AGY_SCENARIO: "slow" });
  const start = await runCompanion(["research", "--input", inputFile(tempDir(), "--detach what is X?")], { cwd: repo, env: slow.env });
  const id = /Started detached job (\S+)/.exec(start.stdout)?.[1];
  assert.ok(id, start.stdout);
  const waited = await runCompanion(["status", "--input", inputFile(tempDir(), `${id} --wait`)], { cwd: repo, env: slow.env });
  assert.match(waited.stdout, new RegExp(`${id}\\s+research\\s+level read\\s+done`));
  const res = await runCompanion(["result", "--input", inputFile(tempDir(), id)], { cwd: repo, env: slow.env });
  assert.match(res.stdout, /FAKE_ANSWER/);

  const hang = fakeEnv({ FAKE_AGY_SCENARIO: "hang" });
  const h = await runCompanion(["ask", "--input", inputFile(tempDir(), "--detach hang forever")], { cwd: repo, env: hang.env });
  const hid = /Started detached job (\S+)/.exec(h.stdout)?.[1];
  assert.ok(hid, h.stdout);
  // Give worker a moment to claim & start.
  await new Promise((r) => setTimeout(r, 400));
  const bare = await runCompanion(["cancel", "--input", inputFile(tempDir(), "")], { cwd: repo, env: hang.env });
  assert.equal(bare.code, 2);
  assert.match(bare.stdout, /Name the job to cancel, or pass --all/);
  const can = await runCompanion(["cancel", "--input", inputFile(tempDir(), hid)], { cwd: repo, env: hang.env });
  assert.equal(can.code, 0, can.stdout);
  const fin = await runCompanion(["status", "--input", inputFile(tempDir(), `${hid} --wait`)], { cwd: repo, env: hang.env });
  assert.match(fin.stdout, /cancelled/);
});

// Windows has no catchable SIGTERM: Claude Code stops a task there by ending the process
// tree, which takes agy (started in the same tree) with it.
test("attached run: a stop signal stops agy and records the job as cancelled", { skip: process.platform === "win32" ? "no catchable SIGTERM on Windows" : false }, async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: "hang" });
  const child = spawn(process.execPath, [COMPANION, "ask", "--input", inputFile(tempDir(), "long question")], { cwd: repo, env });
  let stdout = "";
  child.stdout.on("data", (d) => { stdout += d; });
  const closed = new Promise((r) => child.on("close", (code) => r(code)));
  // Wait until agy is running, then stop the command as Claude Code stops a task.
  for (let i = 0; i < 100 && !runs(log).length; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(runs(log).length, 1, "agy started");
  const startedAt = Date.now();
  child.kill("SIGTERM");
  assert.equal(await closed, 143, stdout);
  assert.ok(Date.now() - startedAt < 15000, "agy was stopped instead of running to its end");
  assert.match(stdout, /The run was stopped: the process running it received SIGTERM/);
  const id = /job (\d{8}-\d{6}-[a-z0-9]{4})/.exec(stdout)?.[1];
  assert.ok(id, stdout);
  const st = await runCompanion(["status", "--input", inputFile(tempDir(), id)], { cwd: repo, env });
  assert.match(st.stdout, new RegExp(`${id}\\s+ask\\s+level read\\s+cancelled`));
});

test("_worker rejects invalid job ids without writing outside jobs directory", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env } = fakeEnv();
  const r = await runCompanion(["_worker", "--cwd", repo, "--job", "../../evil"], { cwd: repo, env });
  assert.notEqual(r.code, 0);
  assert.ok(!existsSync(join(repo, "evil")));
});

test("transfer: runs attached, uses the hook's transcript, rejects --write/--resume, and is NOT tracked in ledger", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const cfg = tempDir();
  const projDir = join(cfg, "projects", "some-project");
  mkdirSync(projDir, { recursive: true });
  const s1 = join(projDir, "session-1.jsonl");
  const s2 = join(projDir, "session-2.jsonl");
  writeFileSync(s1, '{"type":"user"}\n');
  writeFileSync(s2, '{"type":"user"}\n');
  const { env, log } = fakeEnv({ CLAUDE_CONFIG_DIR: cfg, AGY_CC_TRANSCRIPT: s1, AGY_CC_CLAUDE_SESSION: "sess-a" });

  assert.equal((await runCompanion(["transfer", "--input", inputFile(tempDir(), "--write brief")], { cwd: repo, env })).code, 2);
  assert.equal((await runCompanion(["transfer", "--input", inputFile(tempDir(), "--resume brief")], { cwd: repo, env })).code, 2);
  for (const gone of ["--background", "--foreground"]) {
    assert.equal((await runCompanion(["transfer", "--input", inputFile(tempDir(), `${gone} brief`)], { cwd: repo, env })).code, 2, `${gone} is gone`);
  }

  const r = await runCompanion(["transfer", "--input", inputFile(tempDir(), "Goal: finish the parser.")], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /^\[agy\] starting transfer · /);
  assert.match(r.stdout, /agy --conversation 11111111-2222-3333-4444-555555555555 --add-dir "/);
  assert.match(r.stdout, /does not track or clean up/);
  const [call] = runs(log);
  const dir = call.args[call.args.indexOf("--add-dir") + 1];
  assert.ok(existsSync(join(dir, "session-1.jsonl")), "the hook session's transcript was copied");
  assert.match(call.prompt, /## Handoff brief\nGoal: finish the parser\./);
  assert.match(call.prompt, /READ-ONLY/);
  assert.match(call.prompt, /covers only this first reply\. When the user continues, their own agy settings decide what you may do/,
    "the model is told the read-only policy does not carry over to the user's own continuation");

  const convList = await runCompanion(["conversations", "--input", inputFile(tempDir(), "--all")], { cwd: repo, env });
  assert.match(convList.stdout, /none/, "handoff conversation is not tracked");
});

test("transfer without a usable transcript relies on the brief; with --detach its result ends with the continue command", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const cfg = tempDir();
  const projDir = join(cfg, "projects", "some-project");
  mkdirSync(projDir, { recursive: true });
  const s1 = join(projDir, "session-1.jsonl");
  writeFileSync(s1, '{"type":"user"}\n');

  // The hook's path is the only source besides --source: a missing file means no transcript.
  const missing = fakeEnv({ CLAUDE_CONFIG_DIR: cfg, AGY_CC_TRANSCRIPT: join(projDir, "gone.jsonl") });
  const noCopy = await runCompanion(["transfer", "--input", inputFile(tempDir(), "Goal: finish the parser.")], { cwd: repo, env: missing.env });
  assert.equal(noCopy.code, 0, noCopy.stdout);
  assert.match(noCopy.stdout, /no session transcript was available \(this session's transcript was not found at /);
  assert.match(noCopy.stdout, /agy --conversation 11111111-2222-3333-4444-555555555555\n/, "no --add-dir without a transcript");
  const [call] = runs(missing.log);
  assert.ok(!call.args.includes("--add-dir"));
  assert.doesNotMatch(call.prompt, /## Session transcript/);
  const noHook = await runCompanion(["transfer", "--input", inputFile(tempDir(), "Goal: finish the parser.")], { cwd: repo, env: fakeEnv({ CLAUDE_CONFIG_DIR: cfg }).env });
  assert.match(noHook.stdout, /no session transcript was available \(the plugin's SessionStart hook did not report/);
  const viaSource = await runCompanion(["transfer", "--input", inputFile(tempDir(), `--source "${s1}" Goal: finish the parser.`)], { cwd: repo, env: missing.env });
  assert.match(viaSource.stdout, /--add-dir "/, "--source still supplies a transcript");

  const { env } = fakeEnv({ CLAUDE_CONFIG_DIR: cfg, AGY_CC_TRANSCRIPT: s1, AGY_CC_CLAUDE_SESSION: "sess-a" });
  const start = await runCompanion(["transfer", "--input", inputFile(tempDir(), "--detach Goal: finish the parser.")], { cwd: repo, env });
  assert.equal(start.code, 0, start.stdout);
  const id = /Started detached job (\S+) \(transfer · /.exec(start.stdout)?.[1];
  assert.ok(id, start.stdout);
  assert.match(start.stdout, /It ends with the command to continue the conversation in a terminal\./);
  const waited = await runCompanion(["status", "--input", inputFile(tempDir(), `${id} --wait`)], { cwd: repo, env });
  assert.match(waited.stdout, new RegExp(`${id}\\s+transfer\\s+level read\\s+done`));
  const res = await runCompanion(["result", "--input", inputFile(tempDir(), id)], { cwd: repo, env });
  assert.match(res.stdout, /agy --conversation 11111111-2222-3333-4444-555555555555 --add-dir "/);
  const convList = await runCompanion(["conversations", "--input", inputFile(tempDir(), "--all")], { cwd: repo, env });
  assert.match(convList.stdout, /none/, "a detached handoff is not tracked either");
});

test("conversations & cleanup: preview token, never deletes external UUIDs, release works, resume skips deleted", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv({ FAKE_AGY_UNIQUE_CONV: "1", AGY_CC_CLAUDE_SESSION: "sess-1" });

  // 1) Plugin-created conversation #1 (will be cleaned)
  const a1 = await runCompanion(["ask", "--input", inputFile(tempDir(), "first question")], { cwd: repo, env });
  const c1 = /conversation ([0-9a-f-]{36})/.exec(a1.stdout)?.[1];
  const j1 = /job (\S+)/.exec(a1.stdout)?.[1];
  assert.ok(c1 && j1);

  // 2) Plugin-created conversation #2 (will be released)
  const a2 = await runCompanion(["ask", "--input", inputFile(tempDir(), "second question")], { cwd: repo, env });
  const c2 = /conversation ([0-9a-f-]{36})/.exec(a2.stdout)?.[1];
  assert.ok(c2 && c2 !== c1);

  // 3) External conversation resumed by UUID (must NEVER be tracked or deleted)
  const externalId = "eeeeeeee-ffff-0000-1111-222222222222";
  await runCompanion(["ask", "--input", inputFile(tempDir(), `--resume ${externalId} follow up`)], { cwd: repo, env });

  // List shows c1 and c2, not externalId
  const listed = await runCompanion(["conversations", "--input", inputFile(tempDir(), "")], { cwd: repo, env });
  assert.match(listed.stdout, new RegExp(c1.slice(0, 8)));
  assert.match(listed.stdout, new RegExp(c2.slice(0, 8)));
  assert.doesNotMatch(listed.stdout, new RegExp(externalId.slice(0, 8)));

  // Show details for c1
  const shown = await runCompanion(["conversations", "--input", inputFile(tempDir(), `show ${c1.slice(0, 8)}`)], { cwd: repo, env });
  assert.match(shown.stdout, new RegExp(`conversation ${c1}`));

  // Release c2
  const rel = await runCompanion(["conversations", "--input", inputFile(tempDir(), `release ${c2.slice(0, 8)}`)], { cwd: repo, env });
  assert.equal(rel.code, 0, rel.stdout);
  assert.match(rel.stdout, new RegExp(`agy --conversation ${c2}`));

  // Preview cleanup --all via --preview (only c1 remains tracked; never deletes on preview)
  const preview = await runCompanion(["cleanup", "--preview", "--input", inputFile(tempDir(), "--all")], { cwd: repo, env });
  assert.equal(preview.code, 0, preview.stdout);
  assert.match(preview.stdout, /These 1 agy conversation\(s\) would be deleted/);
  assert.match(preview.stdout, new RegExp(c1.slice(0, 8)));
  assert.doesNotMatch(preview.stdout, new RegExp(c2.slice(0, 8)));
  assert.doesNotMatch(preview.stdout, new RegExp(externalId.slice(0, 8)));
  const token = /--confirm ([a-z0-9]+)/.exec(preview.stdout)?.[1];
  assert.ok(token, preview.stdout);

  // Passing --confirm inside a --preview call is rejected before deleting anything.
  const blockedConfirm = await runCompanion(["cleanup", "--preview", "--input", inputFile(tempDir(), `--confirm ${token}`)], { cwd: repo, env });
  assert.equal(blockedConfirm.code, 2);
  assert.match(blockedConfirm.stdout, /not allowed in preview mode/);

  // Confirm cleanup deletes ONLY c1
  const done = await runCompanion(["cleanup", "--input", inputFile(tempDir(), `--confirm ${token}`)], { cwd: repo, env });
  assert.equal(done.code, 0, done.stdout);
  assert.match(done.stdout, /Deleted 1 agy conversation/);
  const cleanCall = readFakeLog(log).find((e) => e.args && e.args[0] === "conversations" && e.args[1] === "clean");
  assert.deepEqual(cleanCall.args, ["conversations", "clean", "--yes", c1]);

  // Explicit --resume on deleted job explains why
  const resDeleted = await runCompanion(["ask", "--input", inputFile(tempDir(), `--resume ${j1} again`)], { cwd: repo, env });
  assert.equal(resDeleted.code, 2);
  assert.match(resDeleted.stdout, /was deleted/);
});

test("cleanup confirmation skips conversations that became active again after preview", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv({ FAKE_AGY_UNIQUE_CONV: "1" });
  const a1 = await runCompanion(["ask", "--input", inputFile(tempDir(), "initial")], { cwd: repo, env });
  const c1 = /conversation ([0-9a-f-]{36})/.exec(a1.stdout)?.[1];
  const preview = await runCompanion(["cleanup", "--preview", "--input", inputFile(tempDir(), "--all")], { cwd: repo, env });
  const token = /--confirm ([a-z0-9]+)/.exec(preview.stdout)?.[1];
  assert.ok(token);

  // User resumes c1 after preview, bumping its lastUsedAt / lastActiveAt.
  await new Promise((r) => setTimeout(r, 20));
  await runCompanion(["ask", "--input", inputFile(tempDir(), `--resume ${c1} still working`)], { cwd: repo, env });

  const done = await runCompanion(["cleanup", "--input", inputFile(tempDir(), `--confirm ${token}`)], { cwd: repo, env });
  assert.equal(done.code, 0, done.stdout);
  assert.match(done.stdout, /Skipped 1 conversation\(s\) that had new activity after the preview/);
  assert.equal(readFakeLog(log).some((e) => e.args && e.args[1] === "clean"), false, "reactivated conversation was not deleted");
});

test("a failed delete command is checked against agy's list: gone conversations are dropped, the rest stay tracked", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env } = fakeEnv({ FAKE_AGY_UNIQUE_CONV: "1" });
  const ids = [];
  for (const q of ["one", "two", "three"]) {
    const a = await runCompanion(["ask", "--input", inputFile(tempDir(), q)], { cwd: repo, env });
    ids.push(/conversation ([0-9a-f-]{36})/.exec(a.stdout)?.[1]);
  }
  const preview = await runCompanion(["cleanup", "--preview", "--input", inputFile(tempDir(), "--all")], { cwd: repo, env });
  const token = /--confirm ([a-z0-9]+)/.exec(preview.stdout)?.[1];
  assert.ok(token, preview.stdout);

  // agy deletes one conversation and then fails.
  const done = await runCompanion(["cleanup", "--input", inputFile(tempDir(), `--confirm ${token}`)], { cwd: repo, env: { ...env, FAKE_AGY_CLEAN_FAIL: "partial" } });
  assert.equal(done.code, 1, done.stdout);
  assert.match(done.stdout, /agy's delete command failed \(exit 1: clean failed after the first conversation\); 1 of 3 are gone, 2 remain: /);
  assert.match(done.stdout, /Deleted 1 of 3; the rest failed/);
  const listed = await runCompanion(["conversations", "--input", inputFile(tempDir(), "--workspace")], { cwd: repo, env });
  const tracked = ids.filter((id) => listed.stdout.includes(id.slice(0, 8)));
  assert.equal(tracked.length, 2, listed.stdout);

  // A successful delete command (exit 0) is taken as deleting the whole batch.
  const again = await runCompanion(["cleanup", "--preview", "--input", inputFile(tempDir(), "--all")], { cwd: repo, env });
  const token2 = /--confirm ([a-z0-9]+)/.exec(again.stdout)?.[1];
  const ok = await runCompanion(["cleanup", "--input", inputFile(tempDir(), `--confirm ${token2}`)], { cwd: repo, env });
  assert.equal(ok.code, 0, ok.stdout);
  assert.match(ok.stdout, /Deleted 2 agy conversation\(s\)\./);
});

test("agy's conversation list: unrecognized or failed output is shown and changes nothing; unreadable times block only age-based selection", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, convs, home } = fakeEnv({ FAKE_AGY_UNIQUE_CONV: "1" });
  const a1 = await runCompanion(["ask", "--input", inputFile(tempDir(), "initial")], { cwd: repo, env });
  const c1 = /conversation ([0-9a-f-]{36})/.exec(a1.stdout)?.[1];
  assert.ok(c1, a1.stdout);
  const run = (sub, input, extra = {}) => runCompanion([sub, ...(sub === "cleanup" ? ["--preview"] : []), "--input", inputFile(tempDir(), input)], { cwd: repo, env: { ...env, ...extra } });

  const unknown = { FAKE_AGY_LIST_FORMAT: "unknown" };
  const listed = await run("conversations", "--workspace", unknown);
  assert.equal(listed.code, 0, listed.stdout);
  assert.match(listed.stdout, /does not recognize\. agy printed:\n {4}Conversations: \(new layout\)\n {6}something unexpected/);
  assert.match(listed.stdout, new RegExp(`${c1.slice(0, 8)}.*\\(plugin\\)`));
  const cleanUnknown = await run("cleanup", "--all", unknown);
  assert.equal(cleanUnknown.code, 2);
  assert.match(cleanUnknown.stdout, /agy printed:[\s\S]*nothing was selected/);
  const explicit = await run("conversations", `clean ${c1.slice(0, 8)}`, unknown);
  assert.equal(explicit.code, 2);
  assert.match(explicit.stdout, /nothing was selected/);

  const failed = await run("conversations", "--workspace", { FAKE_AGY_LIST_FAIL: "1" });
  assert.match(failed.stdout, /could not be read \(exit 1: list failed\)/);
  assert.match(failed.stdout, new RegExp(c1.slice(0, 8)), "the entry is kept");

  const badtime = { FAKE_AGY_LIST_FORMAT: "badtime" };
  const listedBad = await run("conversations", "--workspace", badtime);
  assert.match(listedBad.stdout, new RegExp(`1 row\\(s\\) of agy's list could not be read[\\s\\S]*agy printed:\\n {4}${c1}`));
  const ageBased = await run("cleanup", "--older-than 0s", badtime);
  assert.equal(ageBased.code, 0, ageBased.stdout);
  assert.match(ageBased.stdout, /Not selected: 1 conversation\(s\) whose row in agy's list could not be read/);
  assert.match(ageBased.stdout, /No conversations to delete\./);
  const all = await run("cleanup", "--all", badtime);
  assert.match(all.stdout, /These 1 agy conversation\(s\) would be deleted/, "--all does not depend on activity");

  // agy's real empty-list wording counts as an empty list: the entry is dropped (backdated
  // past the grace period that protects entries created while the list was being read).
  const ledgerFile = join(home, "conversations.json");
  const data = JSON.parse(readFileSync(ledgerFile, "utf8"));
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  for (const c of Object.values(data.conversations)) { c.createdAt = hourAgo; c.lastUsedAt = hourAgo; }
  writeFileSync(ledgerFile, JSON.stringify(data));
  writeFileSync(convs, "{}");
  const empty = await run("conversations", "--workspace");
  assert.match(empty.stdout, /1 conversation\(s\) no longer in agy's history were dropped/);
  assert.doesNotMatch(empty.stdout, /Note:/);
});

test("write level stops and warns when workspace path has glob chars blocking .git protection; --allow-unprotected-git proceeds", async () => {
  const parent = tempDir("agy-cc-glob-");
  const repo = join(parent, "project[1]");
  mkdirSync(repo, { recursive: true });
  gitSync(repo, "init", "-q");
  gitSync(repo, "config", "user.email", "t@example.com");
  gitSync(repo, "config", "user.name", "t");
  writeFiles(repo, { "a.js": "1\n" });
  gitSync(repo, "add", "-A");
  gitSync(repo, "commit", "-qm", "init");

  const { env, log } = fakeEnv();
  const wrongLevel = await runCompanion(["ask", "--input", inputFile(tempDir(), "--allow-unprotected-git hi")], { cwd: repo, env });
  assert.equal(wrongLevel.code, 2);
  assert.match(wrongLevel.stdout, /only applies to the write level/);

  const blocked = await runCompanion(["rescue", "--input", inputFile(tempDir(), "fix it")], { cwd: repo, env });
  assert.equal(blocked.code, 2);
  assert.match(blocked.stdout, /cannot write-protect the git path/);
  assert.match(blocked.stdout, /--allow-unprotected-git/);
  assert.equal(runs(log).length, 0);

  const ok = await runCompanion(["rescue", "--input", inputFile(tempDir(), "--allow-unprotected-git fix it")], { cwd: repo, env });
  assert.equal(ok.code, 0, ok.stdout);
  assert.match(ok.stdout, /running without \.git write protection/);
  assert.match(runs(log)[0].prompt, /Do not write inside the git directory\. No file rule enforces this/);
});

test("external UUID --resume includes the current command's role", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv();
  const ext = "eeeeeeee-ffff-0000-1111-222222222222";
  const r = await runCompanion(["rescue", "--input", inputFile(tempDir(), `--resume ${ext} apply the fix`)], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  const [call] = runs(log);
  assert.match(call.prompt, /## Role\nYou are the implementer\./);
});

test("bare --resume stays in the current Claude Code session; without one it uses the workspace's newest", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv({ FAKE_AGY_UNIQUE_CONV: "1" });
  const a = await runCompanion(["ask", "--input", inputFile(tempDir(), "first")], { cwd: repo, env: { ...env, AGY_CC_CLAUDE_SESSION: "sess-a" } });
  const conv = /conversation ([0-9a-f-]{36})/.exec(a.stdout)?.[1];
  assert.ok(conv, a.stdout);

  const other = await runCompanion(["ask", "--input", inputFile(tempDir(), "--resume again")], { cwd: repo, env: { ...env, AGY_CC_CLAUDE_SESSION: "sess-b" } });
  assert.equal(other.code, 2, other.stdout);
  assert.match(other.stdout, /This Claude Code session has no earlier agy conversation/);
  assert.match(other.stdout, /\/agy:conversations --workspace/);

  const byId = await runCompanion(["ask", "--input", inputFile(tempDir(), `--resume ${conv} again`)], { cwd: repo, env: { ...env, AGY_CC_CLAUDE_SESSION: "sess-b" } });
  assert.equal(byId.code, 0, byId.stdout);
  const same = await runCompanion(["ask", "--input", inputFile(tempDir(), "--resume once more")], { cwd: repo, env: { ...env, AGY_CC_CLAUDE_SESSION: "sess-a" } });
  assert.equal(same.code, 0, same.stdout);
  const noSession = await runCompanion(["ask", "--input", inputFile(tempDir(), "--resume and again")], { cwd: repo, env });
  assert.equal(noSession.code, 0, noSession.stdout);
  const calls = runs(log);
  assert.deepEqual(calls.slice(1).map((c) => c.args[c.args.indexOf("--conversation") + 1]), [conv, conv, conv]);

  // Claude Code's own CLAUDE_CODE_SESSION_ID wins over the hook's variable.
  const fromClaude = await runCompanion(["ask", "--input", inputFile(tempDir(), "--resume via claude")], { cwd: repo, env: { ...env, CLAUDE_CODE_SESSION_ID: "sess-a", AGY_CC_CLAUDE_SESSION: "sess-b" } });
  assert.equal(fromClaude.code, 0, fromClaude.stdout);
  const notHook = await runCompanion(["ask", "--input", inputFile(tempDir(), "--resume via claude")], { cwd: repo, env: { ...env, CLAUDE_CODE_SESSION_ID: "sess-c", AGY_CC_CLAUDE_SESSION: "sess-a" } });
  assert.equal(notHook.code, 2, notHook.stdout);
  assert.match(notHook.stdout, /This Claude Code session has no earlier agy conversation/);
  const setupClaude = await runCompanion(["setup", "--input", inputFile(tempDir(), "")], { cwd: repo, env: { ...env, CLAUDE_CODE_SESSION_ID: "sess-a" } });
  assert.match(setupClaude.stdout, /Claude Code session: sess-a \(from Claude Code;/);
  const setupHook = await runCompanion(["setup", "--input", inputFile(tempDir(), "")], { cwd: repo, env: { ...env, AGY_CC_CLAUDE_SESSION: "sess-b" } });
  assert.match(setupHook.stdout, /Claude Code session: sess-b \(from the plugin's SessionStart hook;/);
});

test("models, model preserves existing default effort in echo, and update propagates failures", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env } = fakeEnv();
  const m = await runCompanion(["models", "--input", inputFile(tempDir(), "")], { cwd: repo, env });
  assert.match(m.stdout, /gemini-4-hydrogen-medium\s+Gemini 4 Hydrogen \(Medium\)\s+alias: hydrogen/);

  const set1 = await runCompanion(["model", "--input", inputFile(tempDir(), "hydrogen --effort high")], { cwd: repo, env });
  assert.match(set1.stdout, /now use: model gemini-4-hydrogen-high · effort high/);

  // Changing model without --effort keeps the saved defaultEffort in the echoed resolution.
  const set2 = await runCompanion(["model", "--input", inputFile(tempDir(), "flash")], { cwd: repo, env });
  assert.match(set2.stdout, /now use: model \S*flash\S* · effort high/);
  const show = await runCompanion(["model", "--input", inputFile(tempDir(), "")], { cwd: repo, env });
  assert.match(show.stdout, /Runs without --model use: model \S*flash\S* · effort high \(set with \/agy:model\)/);
  await runCompanion(["model", "--input", inputFile(tempDir(), "default")], { cwd: repo, env });
  const reset = await runCompanion(["model", "--input", inputFile(tempDir(), "")], { cwd: repo, env });
  assert.match(reset.stdout, /Runs without --model use: model agy's current model · effort default \(agy's current model is the one selected in agy's own CLI\)/);

  const updFail = await runCompanion(["update"], { cwd: repo, env: { ...env, FAKE_AGY_UPDATE_FAIL: "1" } });
  assert.equal(updFail.code, 1);
  assert.match(updFail.stdout, /agy update failed/);
});

test("setup reads the model list live (failed and unrecognized are told apart) and probe verifies actual run_command output", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv();

  // Warm cache with a good setup first.
  const ok = await runCompanion(["setup", "--input", inputFile(tempDir(), "")], { cwd: repo, env });
  assert.equal(ok.code, 0, ok.stdout);
  assert.match(ok.stdout, /model list: OK \(5 models, agy signed in[;)]/);
  assert.equal(runs(log).length, 0);

  // Now live `agy models` fails while cache exists -> setup must report FAILED with the exit status.
  const stale = await runCompanion(["setup", "--input", inputFile(tempDir(), "")], { cwd: repo, env: { ...env, FAKE_AGY_MODELS_FAIL: "1" } });
  assert.equal(stale.code, 1);
  assert.match(stale.stdout, /model list: FAILED\. agy models failed \(exit 1: error: authentication required\)\. If agy is not signed in/);
  assert.match(stale.stdout, /cached model list from an earlier run exists/);

  // A successful call with an unknown layout is not a sign-in failure: agy's output is shown.
  const unknown = await runCompanion(["setup", "--input", inputFile(tempDir(), "")], { cwd: repo, env: { ...env, FAKE_AGY_MODELS_FAIL: "unknown" } });
  assert.equal(unknown.code, 1);
  assert.match(unknown.stdout, /model list: NOT RECOGNIZED\. agy models printed output the plugin does not recognize, so the sign-in state is unknown\. agy printed:\n {4}MODELS\n {6}\(new layout\)/);
  assert.doesNotMatch(unknown.stdout, /run `agy` once/);
  const models = await runCompanion(["models", "--input", inputFile(tempDir(), "--refresh")], { cwd: repo, env: { ...env, FAKE_AGY_MODELS_FAIL: "unknown" } });
  assert.match(models.stdout, /\(cached, because agy's list could not be read just now; see below\)/);
  assert.match(models.stdout, /does not recognize/);

  // Fake probe response without run_command tool -> UNKNOWN (not available).
  const fakeProbe = await runCompanion(["setup", "--input", inputFile(tempDir(), "--probe")], { cwd: repo, env: { ...env, FAKE_AGY_SCENARIO: "probe-fake" } });
  assert.match(fakeProbe.stdout, /sandbox: UNKNOWN/);

  // Real run_command tool output -> available, and probe conversation is tracked in ledger.
  const realProbe = await runCompanion(["setup", "--input", inputFile(tempDir(), "--probe")], { cwd: repo, env: { ...env, FAKE_AGY_SCENARIO: "probe-ok" } });
  assert.equal(realProbe.code, 0, realProbe.stdout);
  assert.match(realProbe.stdout, /sandbox: available \(the probe command ran in the sandbox\)/);
  const convs = await runCompanion(["conversations", "--input", inputFile(tempDir(), "--all")], { cwd: repo, env });
  assert.match(convs.stdout, /probe/);
});

test("status reports unconfirmed child exit when killFailed is recorded", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { home, env } = fakeEnv();
  const prevHome = process.env.AGY_CC_HOME;
  process.env.AGY_CC_HOME = home;
  const id = "20261129-010203-kf01";
  try {
    createJob(repo, { id, kind: "ask", level: "read", preview: "stuck" });
    updateJob(repo, id, { status: "cancelled", killFailed: true, endedAt: new Date().toISOString() });
  } finally {
    if (prevHome === undefined) delete process.env.AGY_CC_HOME;
    else process.env.AGY_CC_HOME = prevHome;
  }
  const single = await runCompanion(["status", "--input", inputFile(tempDir(), id)], { cwd: repo, env });
  assert.equal(single.code, 0, single.stdout);
  assert.match(single.stdout, /cancelled \(child exit not confirmed\)/);
  const list = await runCompanion(["status", "--input", inputFile(tempDir(), "")], { cwd: repo, env });
  assert.match(list.stdout, /\[exit unconfirmed\]/);
});

test("sandbox --base review reports omitted review-scope secret paths without post-hoc tracked secret footer spam", async () => {
  const repo = makeRepo({ "a.js": "1\n", ".env.local": "OTHER_TRACKED=1\n", "priv.key": "DELETED_KEY=2\n" });
  const main = gitSync(repo, "rev-parse", "--abbrev-ref", "HEAD").trim();
  gitSync(repo, "switch", "-q", "-c", "feature");
  gitSync(repo, "rm", "-q", "priv.key");
  writeFiles(repo, { "a.js": "2\n" });
  gitSync(repo, "commit", "-qam", "remove key and update a");
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: "review" });
  const r = await runCompanion(["review", "--input", inputFile(tempDir(), `--base ${main}`)], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /1 secret path\(s\) in the review scope were omitted from the overview/);
  assert.doesNotMatch(r.stdout, /secret file\(s\) committed or staged in git/);
  const [call] = runs(log);
  assert.doesNotMatch(call.prompt, /priv\.key|DELETED_KEY|OTHER_TRACKED/);
});

test("nonexistent --cwd fails clearly instead of falling back as a non-git directory", async () => {
  const missing = join(tempDir(), "does-not-exist");
  const { env, log } = fakeEnv();
  const r = await runCompanion(["ask", "--cwd", missing, "--input", inputFile(tempDir(), "hi")], { cwd: tempDir(), env });
  assert.equal(r.code, 2);
  assert.match(r.stdout, /Workspace directory does not exist/);
  assert.equal(runs(log).length, 0);
});
