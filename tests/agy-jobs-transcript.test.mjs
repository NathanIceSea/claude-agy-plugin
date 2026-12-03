import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  ARGV_PROMPT_LIMIT, agyVersion, buildArgs, createEventCollector, describeListProblem, findAgy, isTransientError, killTree, listModels,
  parseConversationList,
} from "../plugins/agy/scripts/lib/agy.mjs";
import {
  JOB_ID_RE, assertJobId, beat, cancelRequested, claimJob, createJob, finishJob, jobPaths, latestConversationJob,
  listJobs, markConversationsDeleted, newJobId, pruneJobs, readJob, reconcile, requestCancel, reserveJobId, updateJob,
} from "../plugins/agy/scripts/lib/jobs.mjs";
import { IS_WIN, findOnPath } from "../plugins/agy/scripts/lib/paths.mjs";
import * as ledger from "../plugins/agy/scripts/lib/ledger.mjs";
import { claudeSessionInfo, currentClaudeSession, pickTranscript, validateSource } from "../plugins/agy/scripts/lib/transcript.mjs";
import { SESSION_HOOK, tempDir } from "./helpers.mjs";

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

test("event collector: init, tools with output, text, result, denied actions", () => {
  const c = createEventCollector();
  c.push({ event: "init", conversation_id: "c1", init: { model: "gemini-4-hydrogen-medium" } });
  c.push({ event: "step_update", step_update: { conversation_id: "c1", step_type: "tool", state: "ACTIVE", tool_info: { name: "run_command" } } });
  const rec = c.push({ event: "step_update", step_update: { conversation_id: "c1", step_type: "tool", state: "ERROR", tool_info: { name: "run_command", error: { message: "denied" }, output: "err out" } } });
  c.push({ event: "step_update", step_update: { step_type: "agent_response", state: "ACTIVE", text_delta: "Hel" } });
  c.push({ event: "step_update", step_update: { step_type: "agent_response", state: "DONE", text_delta: "lo" } });
  c.push({ event: "result", result: { conversation_id: "c1", status: "SUCCESS", response: "", denied_actions: [{ action: "command", display_name: "Bash" }] } });
  assert.equal(rec.kind, "tool");
  assert.equal(c.state.init.model, "gemini-4-hydrogen-medium");
  assert.equal(c.state.tools.length, 1, "ACTIVE steps are not recorded");
  assert.equal(c.state.tools[0].error, "denied");
  assert.equal(c.state.tools[0].output, "err out");
  assert.equal(c.state.text, "Hello");
  assert.equal(c.state.conversationId, "c1");
  assert.equal(c.state.result.denied_actions[0].display_name, "Bash");
});

test("findOnPath searches only absolute PATH entries and never the current working directory", () => {
  const dir = tempDir();
  const exeName = process.platform === "win32" ? "fakeagy.exe" : "fakeagy";
  writeFileSync(join(dir, exeName), "x");
  assert.equal(findOnPath("fakeagy", "."), null, "relative '.' entry is ignored");
  assert.equal(findOnPath("fakeagy", dir), join(dir, exeName));
});

test("parseConversationList: rows by leading UUID, empty list by its first line, raw output otherwise", () => {
  const table = [
    "ID                                    SIZE     MODIFIED             STATUS  TITLE",
    "11111111-2222-3333-4444-555555555555  0.5 MB   2026-11-28 10:17:05  DONE    No saved conversations bug",
    "22222222-2222-3333-4444-555555555555  0B       2026-11-28 10:17:55  DONE    empty",
  ].join("\n");
  const res = parseConversationList(table);
  assert.equal(res.ok, true);
  assert.equal(res.map.size, 2, "title containing 'No saved conversations' does not empty the list");
  assert.deepEqual(res.unreadRows, []);
  const c1 = res.map.get("11111111-2222-3333-4444-555555555555");
  const c2 = res.map.get("22222222-2222-3333-4444-555555555555");
  assert.equal(c1.size, "0.5 MB");
  assert.equal(c2.size, "0B");
  assert.ok(c2.modifiedAt > c1.modifiedAt, "seconds precision is preserved");

  // Rows are found without the header too (only the leading UUID is required).
  assert.equal(parseConversationList(table.split("\n").slice(1).join("\n")).map.size, 2);

  for (const text of ["No saved conversations found.", "No saved conversations.", "no conversations\nRun agy to start one."]) {
    const empty = parseConversationList(text);
    assert.equal(empty.ok, true, text);
    assert.equal(empty.map.size, 0, text);
  }

  // A row whose fields cannot be read still proves the conversation exists, without a time.
  const odd = "11111111-2222-3333-4444-555555555555  weird-format-line-that-fails-regex";
  const partial = parseConversationList(["ID  SIZE  MODIFIED  STATUS  TITLE", odd].join("\n"));
  assert.equal(partial.ok, true);
  assert.equal(partial.map.get("11111111-2222-3333-4444-555555555555").modifiedAt, null);
  assert.deepEqual(partial.unreadRows, [odd]);

  // Neither rows nor a leading "no ... conversations" line: unrecognized, with the raw text.
  for (const text of ["unexpected error output", "", "Warning: update available\nNo saved conversations found."]) {
    const bad = parseConversationList(text);
    assert.equal(bad.ok, false, JSON.stringify(text));
    assert.equal(bad.reason, "unrecognized");
    assert.equal(bad.raw, text);
  }
  assert.match(describeListProblem({ ok: false, reason: "unrecognized", raw: "line one\nline two" }), /does not recognize\. agy printed:\n {4}line one\n {4}line two$/);
  assert.match(describeListProblem({ ok: false, reason: "unrecognized", raw: "" }), /printed nothing/);
  assert.match(describeListProblem({ ok: false, reason: "failed", detail: "exit 1: boom" }), /could not be read \(exit 1: boom\)/);
  assert.equal(describeListProblem({ ok: true, map: new Map(), unreadRows: [] }), "");
});

test("transient errors", () => {
  assert.ok(isTransientError("backend returned an empty conversation id"));
  assert.ok(isTransientError("its database was initialized by another opener"));
  assert.ok(!isTransientError("authentication required"));
});

test("job records: id validation, atomic claim/cancel/finish, stale reconcile and deleted filter", () => {
  process.env.AGY_CC_HOME = tempDir();
  const root = tempDir();
  const id = newJobId();
  assert.match(id, JOB_ID_RE);
  assert.throws(() => assertJobId("../../etc"), /Not a job id/);
  assert.throws(() => jobPaths(root, "../../etc"), /Not a job id/);
  assert.equal(readJob(root, "../../etc"), null);

  // Claim is single-owner; finish checks owner nonce.
  createJob(root, { id, kind: "ask", level: "read" });
  const claimed = claimJob(root, id, { pid: 1, nonce: "n1" });
  assert.equal(claimed.status, "running");
  assert.equal(claimJob(root, id, { pid: 2, nonce: "n2" }), null, "second claim rejected");
  assert.equal(finishJob(root, id, "wrong-nonce", { status: "done" }), null);
  assert.equal(finishJob(root, id, "n1", { status: "done", conversationId: "c1" }).status, "done");
  assert.equal(latestConversationJob(root).conversationId, "c1");

  // Marked deleted is excluded from latestConversationJob.
  markConversationsDeleted(["c1"]);
  assert.equal(latestConversationJob(root), null);

  // Cancelling a queued job prevents later claim.
  const qid = "20260101-000001-qqqq";
  createJob(root, { id: qid, kind: "ask", level: "read" });
  assert.equal(requestCancel(root, qid).status, "cancelled");
  assert.equal(claimJob(root, qid, { pid: 3, nonce: "n3" }), null);

  // Cancelling an active running job sets cancelRequested and finishJob lands in cancelled.
  const rid = "20260101-000002-rrrr";
  createJob(root, { id: rid, kind: "ask", level: "read" });
  claimJob(root, rid, { pid: 4, nonce: "n4" });
  beat(root, rid);
  const cr = requestCancel(root, rid);
  assert.equal(cr.cancelRequested, true);
  assert.ok(cancelRequested(root, rid));
  assert.equal(finishJob(root, rid, "n4", { status: "done" }).status, "cancelled");

  // Stale queued and stale running jobs are reconciled to failed; freshly claimed job stays running.
  const freshR = "20260101-000003-frsh";
  createJob(root, { id: freshR, kind: "ask", level: "read" });
  claimJob(root, freshR, { pid: 50, nonce: "n50" });
  assert.equal(reconcile(root, readJob(root, freshR)).status, "running", "claimJob writes initial heartbeat atomically");
  // Even if the heartbeat file were absent right after claim, startedAt grace keeps it running.
  const graceR = "20260101-000004-grac";
  createJob(root, { id: graceR, kind: "ask", level: "read" });
  updateJob(root, graceR, { status: "running", startedAt: new Date().toISOString(), owner: { pid: 51, nonce: "n51" } });
  assert.equal(reconcile(root, readJob(root, graceR)).status, "running", "startedAt grace protects fresh running job");

  const staleQ = "20250101-000000-stq1";
  createJob(root, { id: staleQ, kind: "ask", level: "read", createdAt: "2025-01-01T00:00:00Z" });
  assert.equal(reconcile(root, readJob(root, staleQ)).status, "failed");

  // Queued job left with an expired heartbeat (simulated crash between beat() and writing running metadata) is also reaped.
  const crashQ = "20250101-000000-crsh";
  createJob(root, { id: crashQ, kind: "ask", level: "read", createdAt: "2025-01-01T00:00:00Z" });
  beat(root, crashQ);
  const expiredHb = new Date(Date.now() - 10 * 60_000);
  utimesSync(jobPaths(root, crashQ).heartbeat, expiredHb, expiredHb);
  assert.equal(reconcile(root, readJob(root, crashQ)).status, "failed", "stale queued job with expired heartbeat is reaped");

  const staleR = "20250101-000001-str1";
  createJob(root, { id: staleR, kind: "ask", level: "read", createdAt: "2025-01-01T00:00:01Z" });
  updateJob(root, staleR, { status: "running", startedAt: "2025-01-01T00:00:01Z", owner: { pid: 5, nonce: "n5" } });
  assert.equal(reconcile(root, readJob(root, staleR)).status, "failed");

  // Pruning keeps active jobs and caps finished ones.
  for (let i = 0; i < 5; i++) {
    const jid = `20260102-00000${i}-aaa${i}`;
    createJob(root, { id: jid, kind: "ask", level: "read", createdAt: `2026-01-02T00:00:0${i}Z` });
    updateJob(root, jid, { status: "done" });
  }
  const activeId = "20250101-000002-runn";
  createJob(root, { id: activeId, kind: "rescue", level: "write", createdAt: "2025-01-01T00:00:02Z" });
  claimJob(root, activeId, { pid: 6, nonce: "n6" });
  pruneJobs(root, 3);
  const left = listJobs(root);
  assert.ok(left.some((j) => j.id === activeId), "active jobs are kept");
  assert.equal(left.filter((j) => j.status !== "running").length, 3);
  delete process.env.AGY_CC_HOME;
});

test("ledger: track, touch, resolveIds, annotate, reconcileMissing and one-time pending token", () => {
  process.env.AGY_CC_HOME = tempDir();
  const id1 = "aaaaaaaa-1111-2222-3333-444444444444";
  const id2 = "bbbbbbbb-1111-2222-3333-444444444444";
  const t0 = new Date(Date.now() - 3600_000).toISOString();
  ledger.track({ id: id1, workspace: "/w", claudeSession: "s1", kind: "ask", preview: "one", jobId: "j1", at: t0 });
  ledger.track({ id: id2, workspace: "/w", claudeSession: "s2", kind: "plan", preview: "two", jobId: "j2", at: t0 });
  assert.equal(ledger.isTracked(id1), true);
  assert.equal(ledger.isTracked("external-uuid"), false);
  assert.equal(ledger.touch("external-uuid"), null, "untracked ids stay untracked");
  assert.equal(ledger.list({ claudeSession: "s1" }).length, 1);

  assert.deepEqual(ledger.resolveIds(["aaaaaaaa"]).ids, [id1]);
  assert.equal(ledger.resolveIds(["aaa"]).errors.length, 1, "prefix < 6 rejected");

  const agyMap = new Map([[id1, { size: "1.2 MB", modifiedAt: Date.now(), status: "DONE", title: "x" }]]);
  // A list that failed or was not recognized says nothing: no entry is marked missing.
  for (const bad of [{ ok: false, reason: "unrecognized", raw: "?" }, { ok: false, reason: "failed", detail: "exit 1" }, null]) {
    const badAnn = ledger.annotate(ledger.list(), bad);
    assert.ok(badAnn.every((c) => !c.missing && !c.activityKnown && c.activeSource === "plugin"));
    assert.equal(ledger.reconcileMissing(badAnn), 0);
  }
  assert.equal(ledger.isTracked(id2), true);

  // A row without a readable time proves existence but gives no activity.
  const noTime = ledger.annotate(ledger.list(), { ok: true, map: new Map([[id1, { size: null, modifiedAt: null }], [id2, { size: null, modifiedAt: null }]]), unreadRows: [] });
  assert.ok(noTime.every((c) => !c.missing && !c.activityKnown && !c.continuedOutside));

  // Entries created concurrently around/after queriedAt are not marked missing.
  const id3 = "cccccccc-1111-2222-3333-444444444444";
  const queriedAt = Date.now() - 1000;
  ledger.track({ id: id3, workspace: "/w", claudeSession: "s1", kind: "ask", preview: "fresh", jobId: "j3", at: new Date().toISOString() });
  const ann = ledger.annotate(ledger.list(), { ok: true, map: agyMap, unreadRows: [] }, { queriedAt });
  const a1 = ann.find((c) => c.id === id1);
  const a2 = ann.find((c) => c.id === id2);
  const a3 = ann.find((c) => c.id === id3);
  assert.equal(a1.continuedOutside, true);
  assert.equal(a1.activityKnown, true);
  assert.equal(a1.missing, false);
  assert.equal(a2.missing, true);
  assert.equal(a3.missing, false, "concurrently created entry is not marked missing");
  assert.equal(ledger.reconcileMissing(ann, { queriedAt }), 1);
  assert.equal(ledger.isTracked(id2), false);
  assert.equal(ledger.isTracked(id3), true);

  const tok = ledger.savePending([{ id: id1, lastActiveAt: 1000 }], "/agy:cleanup");
  const taken = ledger.takePending(tok);
  assert.deepEqual(taken.ids, [id1]);
  assert.equal(taken.items[0].lastActiveAt, 1000);
  assert.throws(() => ledger.takePending(tok), /Unknown or outdated/, "token is one-time");
  delete process.env.AGY_CC_HOME;
});

test("session id: Claude Code's variable first, then the hook's", () => {
  const saved = { a: process.env.CLAUDE_CODE_SESSION_ID, b: process.env.AGY_CC_CLAUDE_SESSION };
  delete process.env.CLAUDE_CODE_SESSION_ID;
  delete process.env.AGY_CC_CLAUDE_SESSION;
  assert.deepEqual(claudeSessionInfo(), { id: null, source: null });
  process.env.AGY_CC_CLAUDE_SESSION = "from-hook";
  assert.deepEqual(claudeSessionInfo(), { id: "from-hook", source: "the plugin's SessionStart hook" });
  process.env.CLAUDE_CODE_SESSION_ID = "from-claude";
  assert.deepEqual(claudeSessionInfo(), { id: "from-claude", source: "Claude Code" });
  assert.equal(currentClaudeSession(), "from-claude");
  for (const [k, v] of [["CLAUDE_CODE_SESSION_ID", saved.a], ["AGY_CC_CLAUDE_SESSION", saved.b]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test("transcript picking: --source is validated; otherwise only the hook's path, never a guess", () => {
  const cfg = tempDir();
  process.env.CLAUDE_CONFIG_DIR = cfg;
  delete process.env.AGY_CC_TRANSCRIPT;
  const dir = join(cfg, "projects", "some-project");
  mkdirSync(dir, { recursive: true });
  const f1 = join(dir, "old.jsonl");
  const f2 = join(dir, "new.jsonl");
  writeFileSync(f1, "{}\n");
  writeFileSync(f2, "{}\n");

  // No hook path: no transcript, even when the project has transcripts.
  const none = pickTranscript();
  assert.equal(none.path, null);
  assert.match(none.why, /did not report/);

  // The hook's path is used as given.
  process.env.AGY_CC_TRANSCRIPT = f1;
  assert.deepEqual(pickTranscript(), { path: f1, how: "this Claude Code session" });
  // A missing file or a non-.jsonl path gives no transcript instead of a guess.
  process.env.AGY_CC_TRANSCRIPT = join(dir, "gone.jsonl");
  assert.match(pickTranscript().why, /not found at/);
  const txt = join(dir, "notes.txt");
  writeFileSync(txt, "x");
  process.env.AGY_CC_TRANSCRIPT = txt;
  assert.match(pickTranscript().why, /not a regular \.jsonl file/);
  delete process.env.AGY_CC_TRANSCRIPT;

  // --source wins and is fully validated: inside the projects folder, a regular file.
  assert.deepEqual(pickTranscript({ source: f2 }), { path: f2, how: "given with --source" });
  const outside = join(tempDir(), "x.jsonl");
  writeFileSync(outside, "{}\n");
  assert.throws(() => pickTranscript({ source: outside }), /must be inside/);
  assert.throws(() => validateSource(join(dir, "gone.jsonl")), /not found/);
  const link = join(dir, "link.jsonl");
  let madeLink = false;
  try { symlinkSync(outside, link); madeLink = true; } catch {}
  if (madeLink) {
    assert.throws(() => validateSource(link), /regular file, not a link/);
    process.env.AGY_CC_TRANSCRIPT = link;
    assert.equal(pickTranscript().path, null, "a link from the hook is not followed");
    delete process.env.AGY_CC_TRANSCRIPT;
  }

  delete process.env.CLAUDE_CONFIG_DIR;
});

test("session-hook writes AGY_CC_CLAUDE_SESSION and AGY_CC_TRANSCRIPT to CLAUDE_ENV_FILE silently", () => {
  const envFile = join(tempDir(), "claude.env");
  const r = spawnSync(process.execPath, [SESSION_HOOK], {
    input: JSON.stringify({ session_id: "sess-123", transcript_path: "/tmp/a'b.jsonl" }),
    env: { ...process.env, CLAUDE_ENV_FILE: envFile },
    encoding: "utf8",
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "", "SessionStart hook prints nothing");
  const body = readFileSync(envFile, "utf8");
  assert.match(body, /export AGY_CC_CLAUDE_SESSION='sess-123'/);
  assert.match(body, /export AGY_CC_TRANSCRIPT='\/tmp\/a'"'"'b\.jsonl'/);
});

test("agyVersion and listModels honor sub-second remaining budgets without amplifying to 1000 ms", () => {
  const dir = tempDir();
  const prevHome = process.env.AGY_CC_HOME;
  process.env.AGY_CC_HOME = dir;
  const slow = join(dir, "slow-agy.mjs");
  writeFileSync(slow, "setTimeout(() => console.log('1.2.3'), 1500);\n");
  try {
    // Expired deadline skips spawning altogether.
    assert.equal(agyVersion(slow, { deadline: Date.now() - 100 }), null);
    const mExp = listModels(slow, { force: true, deadline: Date.now() - 100 });
    assert.equal(mExp.live, false);
    assert.equal(mExp.state, "failed");
    assert.match(mExp.error, /timed out/);

    // Short positive budget (80 ms) must not be amplified to 1000 ms.
    const t0 = Date.now();
    assert.equal(agyVersion(slow, 80), null);
    assert.ok(Date.now() - t0 < 800, "agyVersion did not amplify timeout to 1000 ms");

    const t1 = Date.now();
    const mShort = listModels(slow, { force: true, timeoutMs: 80 });
    assert.equal(mShort.live, false);
    assert.equal(mShort.state, "failed");
    assert.match(mShort.error, /timed out/);
    assert.ok(Date.now() - t1 < 800, "listModels did not amplify timeout to 1000 ms");
  } finally {
    if (prevHome === undefined) delete process.env.AGY_CC_HOME;
    else process.env.AGY_CC_HOME = prevHome;
  }
});

test("agyVersion reads stdout of a successful call only", () => {
  const dir = tempDir();
  const ok = join(dir, "ok-agy.mjs");
  const fail = join(dir, "fail-agy.mjs");
  writeFileSync(ok, "console.log('agy 1.5.20');\n");
  writeFileSync(fail, "process.stdout.write('1.2.3'); process.stderr.write('update to 9.9.9 failed\\n'); process.exit(1);\n");
  assert.equal(agyVersion(ok), "1.5.20");
  assert.equal(agyVersion(fail), null, "a failed call gives no version, whatever it printed");
});

test("findAgy resolves relative AGY_BIN to an absolute path immediately", () => {
  const dir = tempDir();
  const fake = join(dir, "my-agy.mjs");
  writeFileSync(fake, "console.log('1.5.7');\n");
  const prevCwd = process.cwd();
  const prevBin = process.env.AGY_BIN;
  try {
    process.chdir(dir);
    process.env.AGY_BIN = "./my-agy.mjs";
    const found = findAgy();
    assert.ok(isAbsolute(found), "resolved AGY_BIN is absolute");
    assert.equal(found, resolve(dir, "my-agy.mjs"));
  } finally {
    process.chdir(prevCwd);
    if (prevBin === undefined) delete process.env.AGY_BIN;
    else process.env.AGY_BIN = prevBin;
  }
});

test("reserveJobId exclusively creates unique job directories and retries on collision", () => {
  const prevHome = process.env.AGY_CC_HOME;
  process.env.AGY_CC_HOME = tempDir();
  const root = tempDir();
  const origRandom = Math.random;
  try {
    // Force first random value to collide with a pre-existing directory, then succeed on next call.
    let calls = 0;
    Math.random = () => (++calls <= 2 ? 0.123456789 : 0.987654321);
    const id1 = reserveJobId(root);
    const id2 = reserveJobId(root);
    assert.notEqual(id1, id2, "collision triggers retry to a distinct id");
    assert.ok(existsSync(jobPaths(root, id1).dir));
    assert.ok(existsSync(jobPaths(root, id2).dir));
  } finally {
    Math.random = origRandom;
    if (prevHome === undefined) delete process.env.AGY_CC_HOME;
    else process.env.AGY_CC_HOME = prevHome;
  }
});

test("killTree on Windows reports unconfirmed (false) when falling back without taskkill", async () => {
  if (!IS_WIN) return;
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { stdio: "ignore", windowsHide: true });
  const prevRoot = process.env.SystemRoot;
  const prevWindir = process.env.windir;
  const prevPath = process.env.PATH;
  try {
    delete process.env.SystemRoot;
    delete process.env.windir;
    process.env.PATH = ".";
    const confirmed = killTree(child.pid);
    assert.equal(confirmed, false, "main-process fallback must not claim tree termination was confirmed");
    await new Promise((r) => child.once("close", r));
  } finally {
    if (prevRoot !== undefined) process.env.SystemRoot = prevRoot;
    if (prevWindir !== undefined) process.env.windir = prevWindir;
    process.env.PATH = prevPath;
    try { child.kill(); } catch {}
  }
});
