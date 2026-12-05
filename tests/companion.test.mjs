// End-to-end runs of the companion against the fake agy (tests/fixtures/fake-agy.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createJob, readJob, updateJob } from "../plugins/agy/scripts/lib/jobs.mjs";
import { COMPANION, fakeEnv, gitSync, inputFile, makeRepo, readFakeLog, runCompanion, tempDir, writeFiles } from "./helpers.mjs";

const runs = (log) => readFakeLog(log).filter((r) => r.prompt !== undefined);

test("ask: label line, read-level settings, policy first, request last, answer and footer", async () => {
  const repo = makeRepo({ "a.js": "1\n", ".gitignore": ".env\n" });
  writeFiles(repo, { ".env": "SECRET=1\n" });
  const { env, log } = fakeEnv();
  const input = inputFile(tempDir(), "--model gemini-4-hydrogen-low --prompt What does a.js do?");
  const r = await runCompanion(["ask", "--input", input], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  assert.ok(!existsSync(input), "the input file is deleted");
  assert.match(r.stdout, /FAKE_ANSWER/);
  // The tier in the slug is the effort, so it is not repeated.
  assert.match(r.stdout, /^\[agy\] starting ask · model gemini-4-hydrogen-low · level read\n/, "model and effort are printed before agy runs");
  assert.match(r.stdout, /\[agy\] model gemini-4-hydrogen-low · level read · conversation 11111111-2222-3333-4444-555555555555 · job \d{8}-\d{6}-[a-z0-9]{4}/);
  const [call] = runs(log);
  assert.match(call.prompt, /^\[cc-agy ask\] What does a\.js do\?\n\nSESSION POLICY/);
  assert.ok(call.prompt.trimEnd().endsWith("What does a.js do?"));
  assert.match(call.prompt, /Do not open, print or quote secret files \(\.env/);
  assert.equal(call.settings.toolPermission, "proceed-in-sandbox");
  assert.ok(call.settings.permissions.deny.includes("write_file(*)"));
  assert.ok(call.settings.permissions.deny.includes("mcp(*)"));
  assert.ok(!call.settings.permissions.deny.some((d) => d.startsWith("read_file(")));
  assert.ok(call.args.includes("--disable-slash-commands"));
  assert.equal(call.args[call.args.indexOf("--model") + 1], "gemini-4-hydrogen-low");
});

test("rescue defaults to write, --read and --auto change the level, aliases resolve, auto allows local git", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv();
  await runCompanion(["rescue", "--input", inputFile(tempDir(), "--prompt fix it")], { cwd: repo, env });
  await runCompanion(["rescue", "--input", inputFile(tempDir(), "--read --prompt fix it")], { cwd: repo, env });
  await runCompanion(["rescue", "--input", inputFile(tempDir(), "--auto --model hydrogen --effort xhigh --prompt fix it")], { cwd: repo, env });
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
  const withSetting = fakeEnv({ CC_AGY_SETTINGS: settings });
  const a = await runCompanion(["ask", "--input", inputFile(tempDir(), "--prompt hi")], { cwd: repo, env: withSetting.env });
  // Without a cached model list the recorded name has no known slug and is shown as recorded.
  assert.match(a.stdout, /^\[agy\] starting ask · model agy's current model \(Gemini 4 Hydrogen \(Low\)\) · level read/);
  assert.match(a.stdout, /\[agy\] model agy's current model \(Gemini 4 Hydrogen \(Low\)\) · level read · conversation/);
  const without = fakeEnv({ CC_AGY_SETTINGS: join(tempDir(), "missing.json") });
  const b = await runCompanion(["ask", "--input", inputFile(tempDir(), "--prompt hi")], { cwd: repo, env: without.env });
  assert.match(b.stdout, /\[agy\] model agy's current model · effort default · level read · conversation/);
  assert.ok(!runs(without.log)[0].args.includes("--model"));
  const c = await runCompanion(["ask", "--input", inputFile(tempDir(), "--effort xhigh --prompt hi")], { cwd: repo, env: without.env });
  assert.match(c.stdout, /\[agy\] model agy's current model · effort xhigh · level read · conversation/);
});

test("auto is refused without a sandbox; read then denies all commands", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv({ CC_AGY_SANDBOX: "0" });
  const r = await runCompanion(["rescue", "--input", inputFile(tempDir(), "--auto --prompt fix")], { cwd: repo, env });
  assert.equal(r.code, 2);
  assert.match(r.stdout, /needs agy's terminal sandbox/);
  await runCompanion(["ask", "--input", inputFile(tempDir(), "--prompt hi")], { cwd: repo, env });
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

  const r = await runCompanion(["review", "--input", inputFile(tempDir(), "--prompt naming")], { cwd: repo, env });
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
  const { env, log } = fakeEnv({ CC_AGY_SANDBOX: "0", FAKE_AGY_SCENARIO: "review" });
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
  const r = await runCompanion(["ask", "--input", inputFile(tempDir(), "--prompt list the files")], { cwd: repo, env: okRun.env });
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /RESUMED_ANSWER/);
  assert.match(r.stdout, /blocked by policy: Bash/);
  assert.match(r.stdout, /resumed the conversation once/);
  const calls = runs(okRun.log);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].args.includes("--conversation"));
  assert.match(calls[1].prompt, /^SESSION POLICY[\s\S]*was blocked by the session policy/);

  const failRun = fakeEnv({ FAKE_AGY_SCENARIO: "softdeny-fail" });
  const rf = await runCompanion(["ask", "--input", inputFile(tempDir(), "--prompt list the files")], { cwd: repo, env: failRun.env });
  assert.equal(rf.code, 1, "failed resume does not return 0");
  assert.match(rf.stdout, /NO_RESULT|without a result/);
});

test("a startup error or a success with diagnostic stderr each runs agy once", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  for (const [scenario, code] of [["startup-error", 1], ["startup-warning", 0]]) {
    const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: scenario });
    const r = await runCompanion(["ask", "--prompt", "hi"], { cwd: repo, env });
    assert.equal(r.code, code, r.stdout);
    assert.match(r.stdout, code ? /empty conversation id/ : /FAKE_ANSWER/);
    assert.equal(runs(log).length, 1);
  }
});

test("timeouts preserve partial streamed text even without a result event; without --timeout there is no time limit", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const t1 = fakeEnv({ FAKE_AGY_SCENARIO: "timeout" });
  const r1 = await runCompanion(["ask", "--input", inputFile(tempDir(), "--timeout 60 --prompt big question")], { cwd: repo, env: t1.env });
  assert.equal(r1.code, 1);
  assert.match(r1.stdout, /PARTIAL/);
  assert.match(r1.stdout, /time limit/);

  const t2 = fakeEnv({ FAKE_AGY_SCENARIO: "timeout-no-result" });
  const r2 = await runCompanion(["ask", "--input", inputFile(tempDir(), "--timeout 60 --prompt big question")], { cwd: repo, env: t2.env });
  assert.equal(r2.code, 1);
  assert.match(r2.stdout, /PARTIAL_STREAM/);
  assert.match(r2.stdout, /time limit/);

  // Exit code 3 without a time limit is an ordinary failure, reported with its exit code.
  const r3 = await runCompanion(["ask", "--input", inputFile(tempDir(), "--prompt big question")], { cwd: repo, env: t2.env });
  assert.equal(r3.code, 1);
  assert.match(r3.stdout, /agy finished without a result \(exit 3\)/);
  assert.doesNotMatch(r3.stdout, /time limit/);
  // A reported success with a non-zero exit keeps the answer but is recorded as failed.
  const r4 = await runCompanion(["ask", "--input", inputFile(tempDir(), "--prompt big question")], { cwd: repo, env: t1.env });
  assert.equal(r4.code, 1);
  assert.match(r4.stdout, /PARTIAL/);
  assert.match(r4.stdout, /agy reported success but the process ended with exit 3, so the run is recorded as failed/);
  assert.doesNotMatch(r4.stdout, /time limit/);

  const plain = fakeEnv();
  const none = await runCompanion(["ask", "--input", inputFile(tempDir(), "--prompt hi")], { cwd: repo, env: plain.env });
  assert.equal(none.code, 0, none.stdout);
  const long = await runCompanion(["ask", "--input", inputFile(tempDir(), "--timeout 30000 --prompt hi")], { cwd: repo, env: plain.env });
  assert.equal(long.code, 0, "a long --timeout is accepted in an attached run");
  const [noLimit, withLimit] = runs(plain.log);
  assert.ok(!noLimit.args.includes("--print-timeout"), "without --timeout agy gets no time limit");
  const given = parseInt(withLimit.args[withLimit.args.indexOf("--print-timeout") + 1], 10);
  assert.ok(given > 29990 && given <= 30000, `agy gets the time left of --timeout (${given}s)`);

  const ok20 = await runCompanion(["ask", "--input", inputFile(tempDir(), "--timeout 20 --prompt hi")], { cwd: repo, env: fakeEnv().env });
  assert.equal(ok20.code, 0, "--timeout 20 starts and completes cleanly even after prep time");

  const badLow = await runCompanion(["ask", "--input", inputFile(tempDir(), "--timeout 5 --prompt hi")], { cwd: repo, env: t1.env });
  assert.equal(badLow.code, 2);
  assert.match(badLow.stdout, /at least 20/);
});

test("long prompt stdin EPIPE / early exit fails cleanly without crashing companion", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env } = fakeEnv({ FAKE_AGY_SCENARIO: "epipe" });
  const r = await runCompanion(["ask", "--input", inputFile(tempDir(), "--prompt " + "x".repeat(20000))], { cwd: repo, env });
  assert.equal(r.code, 1);
  assert.match(r.stdout, /finished without a result|rejected before reading stdin/);
  assert.doesNotMatch(r.stdout, /agy companion error:/);
});

test("--resume continues the latest conversation; cross-command resume includes new role", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv();
  await runCompanion(["plan", "--input", inputFile(tempDir(), "--prompt Goal: add caching.")], { cwd: repo, env });
  await runCompanion(["plan", "--input", inputFile(tempDir(), "--resume --prompt What about invalidation?")], { cwd: repo, env });
  await runCompanion(["rescue", "--input", inputFile(tempDir(), "--resume --prompt Implement it.")], { cwd: repo, env });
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
  const start = await runCompanion(["research", "--input", inputFile(tempDir(), "--detach --prompt what is X?")], { cwd: repo, env: slow.env });
  const id = /Started detached job (\S+)/.exec(start.stdout)?.[1];
  assert.ok(id, start.stdout);
  const waited = await runCompanion(["status", "--input", inputFile(tempDir(), `${id} --wait`)], { cwd: repo, env: slow.env });
  assert.match(waited.stdout, new RegExp(`${id}\\s+research\\s+level read\\s+done`));
  const res = await runCompanion(["result", "--input", inputFile(tempDir(), id)], { cwd: repo, env: slow.env });
  assert.match(res.stdout, /FAKE_ANSWER/);

  const hang = fakeEnv({ FAKE_AGY_SCENARIO: "hang" });
  const h = await runCompanion(["ask", "--input", inputFile(tempDir(), "--detach --prompt hang forever")], { cwd: repo, env: hang.env });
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
  const child = spawn(process.execPath, [COMPANION, "ask", "--input", inputFile(tempDir(), "--prompt long question")], { cwd: repo, env });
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
  const { env, log } = fakeEnv({ CLAUDE_CONFIG_DIR: cfg, CC_AGY_TRANSCRIPT: s1, CC_AGY_CLAUDE_SESSION_ID: "sess-a" });

  assert.equal((await runCompanion(["transfer", "--input", inputFile(tempDir(), "--write --prompt brief")], { cwd: repo, env })).code, 2);
  assert.equal((await runCompanion(["transfer", "--input", inputFile(tempDir(), "--resume --prompt brief")], { cwd: repo, env })).code, 2);
  for (const gone of ["--background", "--foreground"]) {
    assert.equal((await runCompanion(["transfer", "--input", inputFile(tempDir(), `${gone} --prompt brief`)], { cwd: repo, env })).code, 2, `${gone} is gone`);
  }

  const r = await runCompanion(["transfer", "--input", inputFile(tempDir(), "--prompt Goal: finish the parser.")], { cwd: repo, env });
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
  const missing = fakeEnv({ CLAUDE_CONFIG_DIR: cfg, CC_AGY_TRANSCRIPT: join(projDir, "gone.jsonl") });
  const noCopy = await runCompanion(["transfer", "--input", inputFile(tempDir(), "--prompt Goal: finish the parser.")], { cwd: repo, env: missing.env });
  assert.equal(noCopy.code, 0, noCopy.stdout);
  assert.match(noCopy.stdout, /no session transcript was available \(this session's transcript was not found at /);
  assert.match(noCopy.stdout, /agy --conversation 11111111-2222-3333-4444-555555555555\n/, "no --add-dir without a transcript");
  const [call] = runs(missing.log);
  assert.ok(!call.args.includes("--add-dir"));
  assert.doesNotMatch(call.prompt, /## Session transcript/);
  const noHook = await runCompanion(["transfer", "--input", inputFile(tempDir(), "--prompt Goal: finish the parser.")], { cwd: repo, env: fakeEnv({ CLAUDE_CONFIG_DIR: cfg }).env });
  assert.match(noHook.stdout, /no session transcript was available \(the plugin's SessionStart hook did not report/);
  const viaSource = await runCompanion(["transfer", "--input", inputFile(tempDir(), `--source "${s1}" --prompt Goal: finish the parser.`)], { cwd: repo, env: missing.env });
  assert.match(viaSource.stdout, /--add-dir "/, "--source still supplies a transcript");

  const { env } = fakeEnv({ CLAUDE_CONFIG_DIR: cfg, CC_AGY_TRANSCRIPT: s1, CC_AGY_CLAUDE_SESSION_ID: "sess-a" });
  const start = await runCompanion(["transfer", "--input", inputFile(tempDir(), "--detach --prompt Goal: finish the parser.")], { cwd: repo, env });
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

test("clean and cleanup list candidates; confirmed deletion checks management, existence and running jobs", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, home, convs, log } = fakeEnv({ CC_AGY_CLAUDE_SESSION_ID: "sess-1" });
  const [remove, missing, active, release, external, recent] = ["01234567", "12345678", "23456789", "3456789a", "456789ab", "56789abc"]
    .map((prefix) => prefix + "-2222-3333-4444-555555555555");
  const ledgerFile = join(home, "conversations.json");
  const old = new Date(Date.now() - 86400000 * 10).toISOString();
  writeFileSync(ledgerFile, JSON.stringify({ version: 1, conversations: Object.fromEntries(
    [remove, missing, active, release, recent].map((id) => [id, {
      id, kind: "ask", workspace: repo, claudeSession: "sess-1", preview: "question " + id.slice(0, 8),
      createdAt: old, lastUsedAt: id === recent ? new Date(Date.now() + 60_000).toISOString() : old, jobIds: [],
    }]),
  ) }));
  writeFileSync(convs, JSON.stringify(Object.fromEntries([remove, active, release, external]
    .map((id) => [id, { id, size: "8 KB", modifiedAt: Date.now() - 86400000 * 8 }]))));
  const prev = process.env.CC_AGY_HOME;
  const activeJobId = "20261129-010203-busy";
  process.env.CC_AGY_HOME = home;
  try { createJob(repo, { id: activeJobId, kind: "ask", level: "read", conversationId: active }); }
  finally { if (prev === undefined) delete process.env.CC_AGY_HOME; else process.env.CC_AGY_HOME = prev; }
  const run = (...args) => runCompanion(args, { cwd: repo, env });
  const calls = () => readFakeLog(log).filter(({ args }) => args[0] === "conversations");
  const shown = await run("conversations", "show", remove.slice(0, 6));
  assert.match(shown.stdout, new RegExp(remove));
  const released = await run("conversations", "release", release.slice(0, 7));
  assert.match(released.stdout, /Released 1/);
  assert.equal(calls().length, 1, "release does not query agy");
  const mixed = await run("conversations", "clean", remove, external);
  assert.equal(mixed.code, 2);
  assert.ok(mixed.stdout.includes(external) && mixed.stdout.includes(remove));
  const selected = await run("conversations", "clean", remove.slice(0, 6), missing, active, recent);
  assert.match(selected.stdout, new RegExp("No longer in agy's history \\(dropped from the conversation ledger\\): " + missing.slice(0, 8)));
  assert.match(selected.stdout, new RegExp("Not listed, a job is running: " + active.slice(0, 8)));
  assert.match(selected.stdout, new RegExp("Not listed, created or used while agy's list was being read: " + recent.slice(0, 8) + "$", "m"));
  assert.doesNotMatch(selected.stdout, new RegExp("  " + active));
  assert.match(selected.stdout, new RegExp(remove + ".*8 KB.*continued outside the plugin"));
  assert.match(selected.stdout, /Total candidates: 1/);
  const restoreMissing = () => {
    const ledgerData = JSON.parse(readFileSync(ledgerFile, "utf8"));
    ledgerData.conversations[missing] = { id: missing, kind: "ask", workspace: repo, claudeSession: "sess-1", preview: "question", createdAt: old, lastUsedAt: old, jobIds: [] };
    writeFileSync(ledgerFile, JSON.stringify(ledgerData));
  };
  restoreMissing();
  const older = await run("cleanup");
  assert.match(older.stdout, /Total candidates: 1/);
  assert.match(older.stdout, new RegExp(remove));
  assert.match(older.stdout, new RegExp("dropped from the conversation ledger\\): " + missing.slice(0, 8)));
  assert.match(older.stdout, new RegExp("Not listed, a job is running: " + active.slice(0, 8)));
  assert.doesNotMatch((await run("cleanup", "--older-than", "9d")).stdout, /a job is running/);
  assert.equal(calls().filter(({ args }) => args[1] === "clean").length, 0);
  // A running conversation can disappear from agy's list before the delete step.
  restoreMissing();
  const agyConversations = JSON.parse(readFileSync(convs, "utf8"));
  delete agyConversations[active];
  writeFileSync(convs, JSON.stringify(agyConversations));
  const badId = await run("conversations", "delete", remove.slice(0, 8));
  assert.equal(badId.code, 2);
  const done = await run("conversations", "delete", remove.toUpperCase(), remove, missing, active, release, external);
  assert.equal(done.code, 0, done.stdout);
  assert.match(done.stdout, /Deleted 1 agy conversation\(s\)\. Skipped 4\. Failed 0\./);
  assert.match(done.stdout, new RegExp(missing + ".*already absent"));
  assert.match(done.stdout, new RegExp(active + ".*job is running"));
  assert.match(done.stdout, new RegExp(external + ".*not managed"));
  assert.deepEqual(calls().filter(({ args }) => args[1] === "clean").map(({ args }) => args.slice(3)), [[remove]]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(ledgerFile, "utf8")).conversations), [active, recent]);
  process.env.CC_AGY_HOME = home;
  try { assert.ok(!readJob(repo, activeJobId).conversationDeleted); }
  finally { if (prev === undefined) delete process.env.CC_AGY_HOME; else process.env.CC_AGY_HOME = prev; }
});

test("failed batches recheck a recognized list or fall back to individual deletes", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  for (const readable of [true, false]) {
    const { env, home, convs } = fakeEnv({ FAKE_AGY_UNIQUE_CONV: "1" });
    const ids = [];
    for (const q of ["one", "two", "three"]) {
      const a = await runCompanion(["ask", "--prompt", q], { cwd: repo, env });
      ids.push(/conversation ([0-9a-f-]{36})/.exec(a.stdout)[1]);
    }
    const ledgerFile = join(home, "conversations.json");
    if (!readable) {
      const data = JSON.parse(readFileSync(convs, "utf8"));
      delete data[ids[1]];
      writeFileSync(convs, JSON.stringify(data));
    }
    const extra = readable ? { FAKE_AGY_CLEAN_FAIL: "partial" } : { FAKE_AGY_LIST_FAIL: "1" };
    const done = await runCompanion(["conversations", "delete", ...ids], { cwd: repo, env: { ...env, ...extra } });
    assert.equal(done.code, 1, done.stdout);
    const tracked = Object.keys(JSON.parse(readFileSync(ledgerFile, "utf8")).conversations);
    if (readable) {
      assert.deepEqual(tracked, ids.slice(1));
      assert.match(done.stdout, /Deleted 1 agy conversation\(s\)\. Skipped 0\. Failed 2\./);
      assert.match(done.stdout, /clean failed after the first conversation/);
    } else {
      assert.deepEqual(tracked, [ids[1]]);
      assert.match(done.stdout, /trying eligible conversations individually/);
      assert.match(done.stdout, /Deleted 2 agy conversation\(s\)\. Skipped 0\. Failed 1\./);
    }
  }
});

test("agy's conversation list: unrecognized or failed output is shown and changes nothing; unreadable times block only age-based selection", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, convs, home } = fakeEnv({ FAKE_AGY_UNIQUE_CONV: "1" });
  const a1 = await runCompanion(["ask", "--input", inputFile(tempDir(), "--prompt initial")], { cwd: repo, env });
  const c1 = /conversation ([0-9a-f-]{36})/.exec(a1.stdout)?.[1];
  assert.ok(c1, a1.stdout);
  const run = (sub, input, extra = {}) => runCompanion([sub, "--input", inputFile(tempDir(), input)], { cwd: repo, env: { ...env, ...extra } });

  const unknown = { FAKE_AGY_LIST_FORMAT: "unknown" };
  const listed = await run("conversations", "--workspace", unknown);
  assert.equal(listed.code, 0, listed.stdout);
  assert.match(listed.stdout, /does not recognize\. agy printed:\n {4}Conversations: \(new layout\)\n {6}something unexpected/);
  assert.match(listed.stdout, new RegExp(`${c1.slice(0, 8)}.*\\(plugin\\)`));
  const cleanUnknown = await run("cleanup", "--all", unknown);
  assert.equal(cleanUnknown.code, 2);
  assert.match(cleanUnknown.stdout, /agy printed:[\s\S]*nothing was selected/);
  const explicit = await run("conversations", `clean ${c1.slice(0, 8)}`, unknown);
  assert.equal(explicit.code, 0);
  assert.match(explicit.stdout, /the conversation ledger/);
  assert.match(explicit.stdout, /Total candidates: 1/);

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
  assert.match(all.stdout, /Total candidates: 1/, "--all does not depend on activity");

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
  const parent = tempDir("cc-agy-glob-");
  const repo = join(parent, "project[1]");
  mkdirSync(repo, { recursive: true });
  gitSync(repo, "init", "-q");
  gitSync(repo, "config", "user.email", "t@example.com");
  gitSync(repo, "config", "user.name", "t");
  writeFiles(repo, { "a.js": "1\n" });
  gitSync(repo, "add", "-A");
  gitSync(repo, "commit", "-qm", "init");

  const { env, log } = fakeEnv();
  const wrongLevel = await runCompanion(["ask", "--input", inputFile(tempDir(), "--allow-unprotected-git --prompt hi")], { cwd: repo, env });
  assert.equal(wrongLevel.code, 2);
  assert.match(wrongLevel.stdout, /only applies to the write level/);

  const blocked = await runCompanion(["rescue", "--input", inputFile(tempDir(), "--prompt fix it")], { cwd: repo, env });
  assert.equal(blocked.code, 2);
  assert.match(blocked.stdout, /cannot write-protect the git path/);
  assert.match(blocked.stdout, /--allow-unprotected-git/);
  assert.equal(runs(log).length, 0);

  const ok = await runCompanion(["rescue", "--input", inputFile(tempDir(), "--allow-unprotected-git --prompt fix it")], { cwd: repo, env });
  assert.equal(ok.code, 0, ok.stdout);
  assert.match(ok.stdout, /running without \.git write protection/);
  assert.match(runs(log)[0].prompt, /Do not write inside the git directory\. No file rule enforces this/);
});

test("external UUID --resume includes the current command's role", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv();
  const ext = "eeeeeeee-ffff-0000-1111-222222222222";
  const r = await runCompanion(["rescue", "--input", inputFile(tempDir(), `--resume ${ext} --prompt apply the fix`)], { cwd: repo, env });
  assert.equal(r.code, 0, r.stdout);
  const [call] = runs(log);
  assert.match(call.prompt, /## Role\nYou are the implementer\./);
});

test("bare --resume stays in the current Claude Code session; without one it uses the workspace's newest", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env, log } = fakeEnv({ FAKE_AGY_UNIQUE_CONV: "1" });
  const a = await runCompanion(["ask", "--input", inputFile(tempDir(), "--prompt first")], { cwd: repo, env: { ...env, CC_AGY_CLAUDE_SESSION_ID: "sess-a" } });
  const conv = /conversation ([0-9a-f-]{36})/.exec(a.stdout)?.[1];
  assert.ok(conv, a.stdout);

  const other = await runCompanion(["ask", "--input", inputFile(tempDir(), "--resume --prompt again")], { cwd: repo, env: { ...env, CC_AGY_CLAUDE_SESSION_ID: "sess-b" } });
  assert.equal(other.code, 2, other.stdout);
  assert.match(other.stdout, /This Claude Code session has no earlier agy conversation/);
  assert.match(other.stdout, /\/agy:conversations --workspace/);

  const byId = await runCompanion(["ask", "--input", inputFile(tempDir(), `--resume ${conv} --prompt again`)], { cwd: repo, env: { ...env, CC_AGY_CLAUDE_SESSION_ID: "sess-b" } });
  assert.equal(byId.code, 0, byId.stdout);
  const same = await runCompanion(["ask", "--input", inputFile(tempDir(), "--resume --prompt once more")], { cwd: repo, env: { ...env, CC_AGY_CLAUDE_SESSION_ID: "sess-a" } });
  assert.equal(same.code, 0, same.stdout);
  const noSession = await runCompanion(["ask", "--input", inputFile(tempDir(), "--resume --prompt and again")], { cwd: repo, env });
  assert.equal(noSession.code, 0, noSession.stdout);
  const calls = runs(log);
  assert.deepEqual(calls.slice(1).map((c) => c.args[c.args.indexOf("--conversation") + 1]), [conv, conv, conv]);

  // Claude Code's own CLAUDE_CODE_SESSION_ID wins over the hook's variable.
  const fromClaude = await runCompanion(["ask", "--input", inputFile(tempDir(), "--resume --prompt via claude")], { cwd: repo, env: { ...env, CLAUDE_CODE_SESSION_ID: "sess-a", CC_AGY_CLAUDE_SESSION_ID: "sess-b" } });
  assert.equal(fromClaude.code, 0, fromClaude.stdout);
  const notHook = await runCompanion(["ask", "--input", inputFile(tempDir(), "--resume --prompt via claude")], { cwd: repo, env: { ...env, CLAUDE_CODE_SESSION_ID: "sess-c", CC_AGY_CLAUDE_SESSION_ID: "sess-a" } });
  assert.equal(notHook.code, 2, notHook.stdout);
  assert.match(notHook.stdout, /This Claude Code session has no earlier agy conversation/);
  const setupClaude = await runCompanion(["setup", "--input", inputFile(tempDir(), "")], { cwd: repo, env: { ...env, CLAUDE_CODE_SESSION_ID: "sess-a" } });
  assert.match(setupClaude.stdout, /Claude Code session: sess-a \(from Claude Code;/);
  const setupHook = await runCompanion(["setup", "--input", inputFile(tempDir(), "")], { cwd: repo, env: { ...env, CC_AGY_CLAUDE_SESSION_ID: "sess-b" } });
  assert.match(setupHook.stdout, /Claude Code session: sess-b \(from the plugin's SessionStart hook;/);
});

test("models, model preserves existing default effort in echo, and update propagates failures", async () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const { env } = fakeEnv();
  const m = await runCompanion(["models", "--input", inputFile(tempDir(), "")], { cwd: repo, env });
  assert.match(m.stdout, /gemini-4-hydrogen-medium\s+Gemini 4 Hydrogen \(Medium\)\s+alias: hydrogen/);

  const set1 = await runCompanion(["model", "--input", inputFile(tempDir(), "hydrogen --effort high")], { cwd: repo, env });
  assert.match(set1.stdout, /use: model gemini-4-hydrogen-high \(plugin default\)\./);

  // Changing model without --effort keeps the saved defaultEffort in the echoed resolution.
  const set2 = await runCompanion(["model", "--input", inputFile(tempDir(), "flash")], { cwd: repo, env });
  assert.match(set2.stdout, /use: model gemini-3\.8-flash \(plugin default\) · effort high \(plugin default\)\./);
  const show = await runCompanion(["model", "--input", inputFile(tempDir(), "")], { cwd: repo, env });
  assert.match(show.stdout, /Runs without --model use: model gemini-3\.8-flash \(plugin default\) · effort high \(plugin default\)/);
  await runCompanion(["model", "--input", inputFile(tempDir(), "default")], { cwd: repo, env });
  const reset = await runCompanion(["model", "--input", inputFile(tempDir(), "")], { cwd: repo, env });
  assert.match(reset.stdout, /Runs without --model use: model agy's current model · effort default/);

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
  const prevHome = process.env.CC_AGY_HOME;
  process.env.CC_AGY_HOME = home;
  const id = "20261129-010203-kf01";
  try {
    createJob(repo, { id, kind: "ask", level: "read", preview: "stuck" });
    updateJob(repo, id, { status: "cancelled", killFailed: true, endedAt: new Date().toISOString() });
  } finally {
    if (prevHome === undefined) delete process.env.CC_AGY_HOME;
    else process.env.CC_AGY_HOME = prevHome;
  }
  const single = await runCompanion(["status", "--input", inputFile(tempDir(), id)], { cwd: repo, env });
  assert.equal(single.code, 0, single.stdout);
  assert.match(single.stdout, /cancelled \(exit unconfirmed\)/);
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
  const r = await runCompanion(["ask", "--cwd", missing, "--input", inputFile(tempDir(), "--prompt hi")], { cwd: tempDir(), env });
  assert.equal(r.code, 2);
  assert.match(r.stdout, /Workspace directory does not exist/);
  assert.equal(runs(log).length, 0);
});

test("prompt transport preserves literal text and rejects two sources or stray text", async () => {
  const cwd = tempDir();
  const { env, log } = fakeEnv();
  const input = inputFile(cwd, "--prompt literal file");
  const duplicate = await runCompanion(["ask", "--input", input, "--prompt", "literal argv"], { cwd, env });
  assert.equal(duplicate.code, 2);
  assert.match(duplicate.stdout, /not both/);
  const stray = await runCompanion(["ask", "stray"], { cwd, env });
  assert.equal(stray.code, 2);
  assert.match(stray.stdout, /after the final --prompt/);
  const literal = "--input literal\nWhat's the output of \"hello?";
  const ok = await runCompanion(["ask", "--prompt", literal], { cwd, env });
  assert.equal(ok.code, 0, ok.stdout);
  assert.ok(runs(log)[0].prompt.endsWith(literal));
});

test("short resume ids resolve globally and ambiguous prefixes name their full UUIDs", async () => {
  const cwd = tempDir();
  const { env, log } = fakeEnv();
  const ids = ["abcdef12-2222-3333-4444-555555555555", "abcdef34-2222-3333-4444-555555555555"];
  for (const id of ids) {
    const r = await runCompanion(["ask", "--prompt", "new conversation"], { cwd, env: { ...env, FAKE_AGY_CONV_ID: id } });
    assert.equal(r.code, 0, r.stdout);
  }
  for (const args of [["ask", "--resume", "ABCDEF", "--prompt", "follow up"], ["conversations", "show", "abcdef"]]) {
    const r = await runCompanion(args, { cwd, env });
    assert.equal(r.code, 2);
    assert.match(r.stdout, /Ambiguous conversation id/i);
    for (const id of ids) assert.ok(r.stdout.includes(id), r.stdout);
  }
  const missing = await runCompanion(["ask", "--resume", "aabbcc", "--prompt", "follow up"], { cwd, env });
  assert.match(missing.stdout, /external conversation requires a full UUID/);
  const ok = await runCompanion(["ask", "--resume", "ABCDEF1", "--prompt", "follow up"], { cwd, env });
  assert.equal(ok.code, 0, ok.stdout);
  assert.equal(runs(log).at(-1).args[runs(log).at(-1).args.indexOf("--conversation") + 1], ids[0]);
});

test("management command conflicts fail before touching agy", async () => {
  const cwd = tempDir();
  const { env, log } = fakeEnv();
  const id = "20261129-010203-busy";
  for (const args of [
    ["cleanup", "--all", "--older-than", "7d"],
    ["conversations", "--all", "--workspace"],
    ["conversations", "list", "abcdef"],
    ["conversations", "show"],
    ["conversations", "show", "abcdef", "abcdef01"],
    ["conversations", "show", "abcdef", "--all"],
    ["conversations", "release"],
    ["conversations", "release", "abcdef", "--all"],
    ["conversations", "clean", "abcdef", "--all"],
    ["conversations", "clean"],
    ["cancel", id, "--all"],
    ["status", "--wait"],
    ["status", id, "--lines", "10"],
    ["model", "default", "--effort", "high"],
    ["model", "reset", "another"],
    ["model", "another", "default"],
    ["models", "--prompt", "text"],
  ]) {
    const r = await runCompanion(args, { cwd, env });
    assert.equal(r.code, 2, args.join(" ") + "\n" + r.stdout);
    if (args[0] === "model") assert.match(r.stdout, /resets both model and effort.*\/agy:model --effort/);
  }
  assert.deepEqual(readFakeLog(log), []);
});

test("new-input creates a private directory and reading removes the input and empty directory", async () => {
  const cwd = tempDir();
  const { env } = fakeEnv({ TMP: cwd, TEMP: cwd, TMPDIR: cwd });
  const created = await runCompanion(["new-input"], { cwd, env });
  assert.equal(created.code, 0, created.stdout);
  const file = created.stdout.trim();
  const dir = dirname(file);
  if (process.platform !== "win32") assert.equal(statSync(dir).mode & 0o777, 0o700);
  writeFileSync(file, "--prompt test");
  const run = await runCompanion(["ask", "--input", file], { cwd, env });
  assert.equal(run.code, 0, run.stdout);
  assert.equal(existsSync(dir), false);
});

test("partial answers and structured verdicts survive result events", async () => {
  const cwd = makeRepo({ "a.js": "before\n" });
  writeFiles(cwd, { "a.js": "after\n" });
  const partial = fakeEnv({ FAKE_AGY_SCENARIO: "partial-error" });
  const failed = await runCompanion(["ask", "--prompt", "hi"], { cwd, env: partial.env });
  assert.equal(failed.code, 1);
  assert.match(failed.stdout, /agy reported ERROR: connection closed\n\nPartial answer:\n\nPARTIAL_TEXT/);
  const structured = fakeEnv({ FAKE_AGY_SCENARIO: "structured-denied" });
  const review = await runCompanion(["review"], { cwd, env: structured.env });
  assert.equal(review.code, 0, review.stdout);
  assert.match(review.stdout, /No findings/);
  assert.equal(runs(structured.log).length, 1);
});

test("a blank final response preserves the streamed answer and prevents a soft-denial continuation", async () => {
  const cwd = tempDir();
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: "whitespace-response" });
  const r = await runCompanion(["ask", "--prompt", "hi"], { cwd, env });
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /^STREAMED_ANSWER$/m);
  assert.match(r.stdout, /blocked by policy: Bash/);
  assert.equal(runs(log).length, 1);
});

test("a review with only secret files in scope ends before running agy", async () => {
  const cwd = makeRepo({ "private/.ENV.Local": "token=before\n" });
  writeFiles(cwd, { "private/.ENV.Local": "token=after\n" });
  for (const CC_AGY_SANDBOX of ["0", "1"]) {
    const { env, log } = fakeEnv({ CC_AGY_SANDBOX });
    const r = await runCompanion(["review"], { cwd, env });
    assert.equal(r.code, 2);
    assert.match(r.stdout, /all changed files match secret-file names \(1\)/);
    assert.equal(runs(log).length, 0);
  }
});

test("models reject labels, suggest cached slugs and use slugs in every run display", async () => {
  const cwd = tempDir();
  const { env, home, log } = fakeEnv();
  const label = "Gemini 4 Hydrogen (High)";
  const slug = "gemini-4-hydrogen-high";
  writeFileSync(env.CC_AGY_SETTINGS, JSON.stringify({ model: label }));
  const run = (...args) => runCompanion(args, { cwd, env });
  const modelList = await run("models");
  assert.match(modelList.stdout, new RegExp("Runs without --model use: model " + slug));
  assert.ok(!modelList.stdout.split("\n")[0].includes(label), "the echo names the slug");
  assert.match(modelList.stdout, new RegExp(slug + "\\s+" + label.replace(/[()]/g, "\\$&")), "the list maps the slug to agy's display name");

  for (const args of [["ask", "--model", label, "--prompt", "question"], ["model", label]]) {
    const invalid = await run(...args);
    assert.equal(invalid.code, 2);
    assert.match(invalid.stdout, new RegExp("Use " + slug));
  }
  const config = join(home, "config.json");
  writeFileSync(config, JSON.stringify({ defaultModel: label }));
  const oldConfig = await run("ask", "--prompt", "question");
  assert.equal(oldConfig.code, 2);
  assert.match(oldConfig.stdout, /\/agy:model <slug>/);
  await run("model", "default");
  const queries = readFakeLog(log).filter(({ args }) => args[0] === "models").length;
  const answer = await runCompanion(["ask", "--prompt", "hi"], { cwd, env: { ...env, FAKE_AGY_REPORTED_MODEL: label } });
  const display = new RegExp("model " + slug + " \\(agy's current model\\)(?! · effort)");
  assert.match(answer.stdout, display);
  const id = /job (\d{8}-\d{6}-[a-z0-9]{4})/.exec(answer.stdout)[1];
  assert.match((await run("status", id)).stdout, display);
  assert.equal(readFakeLog(log).filter(({ args }) => args[0] === "models").length, queries);

  const configured = await run("model", "hydrogen");
  assert.match(configured.stdout, /model gemini-4-hydrogen-medium/);
  assert.equal(JSON.parse(readFileSync(config, "utf8")).defaultModel, "hydrogen");
  await run("model", "future-model");
  const effort = await run("model", "--effort", "high");
  assert.match(effort.stdout, /"future-model" is not in this account's model list/);
});

test("the footer reports a requested effort mismatch once and status preserves the actual tier", async () => {
  const cwd = tempDir();
  const { env, log } = fakeEnv({ FAKE_AGY_REPORTED_MODEL: "Gemini 4 Hydrogen (High)" });
  const run = (...args) => runCompanion(args, { cwd, env });
  await run("model", "hydrogen", "--effort", "low");

  for (const [options, mark] of [[["--model", "hydrogen", "--effort", "LOW"], ""], [[], " (plugin default)"]]) {
    const r = await run("ask", ...options, "--prompt", "hi");
    assert.equal(r.code, 0, r.stdout);
    assert.ok(r.stdout.includes(`starting ask · model gemini-4-hydrogen-low${mark} · level read`), r.stdout);
    assert.ok(r.stdout.includes(`[agy] model gemini-4-hydrogen-high${mark} · level read`), r.stdout);
    assert.equal(r.stdout.match(/^\[agy\] effort low was requested, but agy reports the high tier$/gm)?.length, 1);
    const id = / · job (\S+)/.exec(r.stdout)[1];
    assert.ok((await run("status", id)).stdout.includes(`model gemini-4-hydrogen-high${mark}\n`));
  }
  assert.ok(runs(log).every(({ args }) => args.includes("gemini-4-hydrogen-low") && !args.includes("--effort")));
});

test("setup fails on unreadable versions while normal runs report the problem and continue", async () => {
  const cwd = tempDir();
  for (const [mode, expected] of [
    ["1", /agy version: FAILED \(exit 1: version failed\)/],
    ["unknown", /agy version: NOT RECOGNIZED\. agy printed:\n    new version layout/],
  ]) {
    const { env } = fakeEnv({ FAKE_AGY_VERSION_FAIL: mode });
    const setup = await runCompanion(["setup"], { cwd, env });
    assert.equal(setup.code, 1);
    assert.match(setup.stdout, expected);
    assert.match(setup.stdout, /model list: OK/);
    const run = await runCompanion(["ask", "--prompt", "hi"], { cwd, env });
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /could not read agy version/);
    const update = await runCompanion(["update"], { cwd, env });
    assert.match(update.stdout, mode === "1" ? /version after update: FAILED/ : /version after update: NOT RECOGNIZED/);
  }
});

test("a cancellation present at the end of a soft denial prevents a follow-up", async () => {
  const cwd = tempDir();
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: "softdeny-cancel" });
  const r = await runCompanion(["ask", "--prompt", "list files"], { cwd, env });
  assert.equal(r.code, 1);
  assert.match(r.stdout, /The run was cancelled/);
  assert.doesNotMatch(r.stdout, /resumed the conversation once/);
  assert.equal(runs(log).length, 1);
});

test("update displays the changelog only when its query succeeds", async () => {
  const cwd = tempDir();
  for (const failed of [false, true]) {
    const { env, log } = fakeEnv({ FAKE_AGY_VERSION_ON_UPDATE: "1.5.24", FAKE_AGY_CHANGELOG_FAIL: failed ? "1" : "0" });
    const run = await runCompanion(["update"], { cwd, env });
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /agy version after update: 1\.5\.24/);
    assert.equal(run.stdout.includes("FAKE_CHANGELOG"), !failed);
    assert.ok(readFakeLog(log).some(({ args }) => args[0] === "changelog"));
  }
});
