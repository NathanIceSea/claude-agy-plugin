import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { runAgyOnce } from "../plugins/agy/scripts/lib/agy.mjs";
import { jobPaths, readJob } from "../plugins/agy/scripts/lib/jobs.mjs";
import { COMPANION, FAKE_AGY, fakeEnv, readFakeLog, tempDir } from "./helpers.mjs";

const win = process.platform === "win32";
const posixOnly = win ? "requires POSIX process-group signals" : false;
const windowsOnly = win ? false : "requires Windows taskkill";

async function waitFor(read) {
  const until = Date.now() + 8000;
  while (Date.now() < until) {
    const value = read();
    if (value) return value;
    await delay(25);
  }
  throw new Error("Fake agy did not reach the expected state.");
}

/** Run options for runAgyOnce: the fake agy reads the settings file it is given. */
function runOptions() {
  const dir = tempDir();
  const settingsPath = join(dir, "settings.json");
  writeFileSync(settingsPath, "{}");
  return { cwd: dir, settingsPath, prompt: "stop fixture", timeoutSec: 20 };
}

function taskkillPath(dir) {
  process.env.SystemRoot = dir;
  process.env.windir = dir;
  process.env.PATH = dir;
}

function restoreEnv(previous) {
  for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
  Object.assign(process.env, previous);
}

async function stopFixture(scenario, needsDescendant = false) {
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: scenario });
  const previous = { ...process.env };
  Object.assign(process.env, env);
  let pid;
  let askedAt;
  let ticks = 0;
  const ticker = setInterval(() => { if (askedAt) ticks++; }, 50);
  const run = runAgyOnce(FAKE_AGY, runOptions(), {
    onSpawn: (child) => { pid = child; },
    shouldStop: () => Boolean(askedAt),
  });
  try {
    const ready = await waitFor(() => readFakeLog(log).find((row) => {
      if (needsDescendant) return row.descendant;
      return scenario === "ignore-term" ? row.ready : row.pid;
    }));
    askedAt = Date.now();
    const result = await run;
    if (needsDescendant) assert.throws(() => process.kill(ready.descendant, 0), { code: "ESRCH" });
    return { result, elapsed: Date.now() - askedAt, ticks };
  } finally {
    clearInterval(ticker);
    if (!askedAt && pid) { try { process.kill(-pid, "SIGKILL"); } catch {} }
    restoreEnv(previous);
  }
}

test("POSIX: SIGTERM exits promptly and confirms the process group is gone", { skip: posixOnly, timeout: 15000 }, async () => {
  const { result, elapsed } = await stopFixture("hang");
  assert.equal(result.cancelled, true);
  assert.equal(result.signalCode, "SIGTERM");
  assert.equal(result.killFailed, false);
  assert.ok(elapsed < 2000, `stop took ${elapsed} ms`);
});

test("POSIX: ignored SIGTERM escalates after the grace period, without blocking timers", { skip: posixOnly, timeout: 15000 }, async () => {
  const { result, elapsed, ticks } = await stopFixture("ignore-term");
  assert.equal(result.signalCode, "SIGKILL");
  assert.equal(result.killFailed, false);
  assert.ok(elapsed >= 4800, `stop took ${elapsed} ms`);
  assert.ok(ticks > 50, `only ${ticks} timer callbacks ran`);
});

test("POSIX: SIGKILL clears a group with a descendant that ignores SIGTERM", { skip: posixOnly, timeout: 15000 }, async () => {
  const { result, elapsed } = await stopFixture("stop-tree", true);
  assert.equal(result.signalCode, "SIGTERM");
  assert.equal(result.killFailed, false);
  assert.ok(elapsed >= 4800, `stop took ${elapsed} ms`);
});

// A child process always gets SystemRoot back from Node, so taskkill is made unreachable
// inside this process, after agy has started and before the stop looks for it.
test("Windows: without taskkill only agy is stopped and its exit stays unconfirmed", { skip: windowsOnly, timeout: 15000 }, async () => {
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: "hang" });
  const previous = { ...process.env };
  Object.assign(process.env, env);
  let askedAt;
  const run = runAgyOnce(FAKE_AGY, runOptions(), { shouldStop: () => Boolean(askedAt) });
  try {
    await waitFor(() => readFakeLog(log).find((row) => row.pid));
    taskkillPath(tempDir());
    askedAt = Date.now();
    const result = await run;
    assert.equal(result.cancelled, true);
    assert.ok(result.exitCode !== null || result.signalCode !== null, "agy itself was stopped");
    assert.equal(result.killFailed, true);
  } finally {
    restoreEnv(previous);
  }
});

test("a pending stdin write is closed when agy's exit cannot be confirmed", { timeout: 15000 }, async () => {
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: "ignore-stdin" });
  const previous = { ...process.env };
  Object.assign(process.env, env);
  const spawnChild = ChildProcess.prototype.spawn;
  const kill = process.kill;
  let child;
  let stop = false;
  let run;
  ChildProcess.prototype.spawn = function (options) {
    child = this;
    return spawnChild.call(this, options);
  };
  try {
    run = runAgyOnce(FAKE_AGY, { ...runOptions(), prompt: "x".repeat(8 * 1024 * 1024) }, { shouldStop: () => stop });
  } finally {
    ChildProcess.prototype.spawn = spawnChild;
  }
  const closed = once(child, "close");
  const killChild = child.kill;
  try {
    await waitFor(() => readFakeLog(log).find((row) => row.pid));
    assert.ok(child.stdin.writableLength > 0, "the fake agy leaves a real write pending");
    // Simulate failed tree and main-process termination for this child only.
    if (win) taskkillPath(tempDir());
    else process.kill = (pid, signal) => {
      if (pid === -child.pid) throw Object.assign(new Error("Permission denied"), { code: "EPERM" });
      return kill(pid, signal);
    };
    child.kill = () => false;
    stop = true;
    const result = await run;
    assert.equal(result.killFailed, true);
    assert.equal(result.exitCode, null);
    assert.equal(result.signalCode, null);
    assert.equal(child.stdin.destroyed, true);
  } finally {
    process.kill = kill;
    child.ref();
    killChild.call(child, "SIGKILL");
    await closed;
    restoreEnv(previous);
  }
});

test("Windows: cancelling after agy exits only closes the output pipes", { skip: windowsOnly, timeout: 15000 }, async () => {
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: "pipe-holder" });
  const previous = { ...process.env };
  Object.assign(process.env, env);
  const dir = tempDir();
  writeFileSync(join(dir, "taskkill.exe"), "");
  let taskkillStarted = false;
  let exited = false;
  const spawnChild = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function (options) {
    if (basename(options.file).toLowerCase() === "taskkill.exe") taskkillStarted = true;
    return spawnChild.call(this, options);
  };
  try {
    const result = await runAgyOnce(FAKE_AGY, runOptions(), {
      onExit: () => { exited = true; taskkillPath(dir); },
      shouldStop: () => exited,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.cancelled, true);
    assert.equal(result.killFailed, true);
    assert.equal(taskkillStarted, false);
  } finally {
    ChildProcess.prototype.spawn = spawnChild;
    restoreEnv(previous);
    const descendant = readFakeLog(log).find((row) => row.descendant)?.descendant;
    if (descendant) { try { process.kill(descendant, "SIGKILL"); } catch {} }
  }
});

test("an escaped descendant cannot keep a job open and the unconfirmed exit is saved", { timeout: 15000 }, async () => {
  const cwd = tempDir();
  const { env, home, log } = fakeEnv({ FAKE_AGY_SCENARIO: "pipe-holder" });
  const child = spawn(process.execPath, [COMPANION, "ask", "--prompt", "pipe holder"], { cwd, env, windowsHide: true });
  let out = "";
  child.stderr.on("data", (data) => { out += data; });
  child.stdout.on("data", (data) => { out += data; });
  const closed = new Promise((resolve) => child.on("close", resolve));
  const row = await waitFor(() => readFakeLog(log).find((row) => row.descendant)).catch((error) => { throw new Error(error.message + "\n" + out); });
  const start = Date.now();
  try {
    assert.equal(await closed, 0, out);
    assert.ok(Date.now() - start < 8000, "the job settled while the descendant still had the pipe");
    const note = /\[agy\] the exit of agy's process tree could not be confirmed$/m;
    assert.match(out, note);
    assert.doesNotMatch(out, /stop was requested/);
    const id = / · job (\S+)/.exec(out)?.[1];
    assert.ok(id, out);
    const previous = { ...process.env };
    process.env.AGY_CC_HOME = home;
    try {
      const record = readJob(cwd, id);
      assert.equal(record.status, "done");
      assert.equal(record.killFailed, true);
      assert.match(readFileSync(jobPaths(cwd, id).out, "utf8"), note);
    } finally {
      restoreEnv(previous);
    }
  } finally {
    try { process.kill(row.descendant, "SIGKILL"); } catch {}
  }
});

test("POSIX: a second stop signal force-stops agy before the grace period ends", { skip: posixOnly, timeout: 15000 }, async () => {
  const cwd = tempDir();
  const { env, log } = fakeEnv({ FAKE_AGY_SCENARIO: "ignore-term" });
  const child = spawn(process.execPath, [COMPANION, "ask", "--prompt", "stop twice"], { cwd, env });
  let stdout = "";
  child.stdout.on("data", (data) => { stdout += data; });
  const closed = new Promise((resolve) => child.on("close", resolve));
  const { ready: pid } = await waitFor(() => readFakeLog(log).find((row) => row.ready));
  try {
    child.kill("SIGTERM");
    await waitFor(() => readFakeLog(log).some((row) => row.signal === "SIGTERM"));
    const start = Date.now();
    child.kill("SIGINT");
    assert.equal(await closed, 130, stdout);
    assert.ok(Date.now() - start < 3000);
    await waitFor(() => {
      try { process.kill(pid, 0); return false; } catch (e) { if (e.code === "ESRCH") return true; throw e; }
    });
  } finally {
    try { process.kill(-pid, "SIGKILL"); } catch {}
  }
});
