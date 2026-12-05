// Job records: one directory per run under <data>/jobs/<workspace-key>/<job-id>/, holding
// meta.json, the run spec, the generated settings, a progress log and the final output.
//
// State changes go through a per-job lock and only along these transitions:
//   queued → running (claimed by exactly one owner) → done | failed | cancelled
//   queued → cancelled
// The owner (the process running agy) keeps a heartbeat and watches for a cancel request,
// and is the only process that stops its agy child; nothing is ever killed by a stored
// PID, so a reused PID cannot hit an unrelated process.
import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync, rmdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir, ensureDir, readJson, workspaceKey, writeJson } from "./paths.mjs";

export const JOB_ID_RE = /^\d{8}-\d{6}-[a-z0-9]{4}$/;
export const KEEP_JOBS = 50;
export const HEARTBEAT_MS = 5000;
/** An owner whose heartbeat is older than this is treated as gone. */
export const STALE_MS = 30000;
const SLEEPER = new Int32Array(new SharedArrayBuffer(4));
const ACTIVE = new Set(["queued", "running"]);
const TERMINAL = new Set(["done", "failed", "cancelled"]);

export function jobsRoot() {
  return join(dataDir(), "jobs");
}

export function workspaceJobsDir(root) {
  return join(jobsRoot(), workspaceKey(root));
}

export function newJobId(now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `${stamp}-${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`;
}

/** Allocate a unique job id by exclusively creating its directory (retries on collision). */
export function reserveJobId(root, maxAttempts = 16) {
  const base = ensureDir(workspaceJobsDir(root));
  for (let i = 0; i < maxAttempts; i++) {
    const id = newJobId();
    try {
      mkdirSync(join(base, id), { mode: 0o700 });
      return id;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
  }
  throw new Error("Could not allocate a unique job id.");
}

export function assertJobId(id) {
  if (!JOB_ID_RE.test(String(id))) throw new Error(`Not a job id: ${id}`);
  return id;
}

export function jobPaths(root, id) {
  const dir = join(workspaceJobsDir(root), assertJobId(id));
  return {
    dir,
    meta: join(dir, "meta.json"),
    spec: join(dir, "spec.json"),
    settings: join(dir, "settings.json"),
    log: join(dir, "progress.log"),
    out: join(dir, "output.md"),
    cancel: join(dir, "cancel.request"),
    heartbeat: join(dir, "heartbeat"),
    lock: join(dir, "meta.lock"),
    transcriptDir: join(dir, "transcript"),
  };
}

/** Run fn while holding a directory lock; a lock older than staleMs is taken over. */
export function withLock(lockDir, fn, { timeoutMs = 10000, staleMs = 30000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      mkdirSync(lockDir);
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      try { if (Date.now() - statSync(lockDir).mtimeMs > staleMs) { rmdirSync(lockDir); continue; } } catch {}
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${lockDir}`);
      Atomics.wait(SLEEPER, 0, 0, 25); // locks are held for milliseconds; wait briefly and retry
    }
  }
  try {
    return fn();
  } finally {
    try { rmdirSync(lockDir); } catch {}
  }
}

export function createJob(root, meta) {
  const paths = jobPaths(root, meta.id);
  ensureDir(paths.dir);
  writeJson(paths.meta, { ...meta, status: "queued", workspace: root, createdAt: meta.createdAt || new Date().toISOString() });
  return paths;
}

export function readJob(root, id) {
  if (!JOB_ID_RE.test(String(id))) return null;
  return readJson(jobPaths(root, id).meta, null);
}

/**
 * Apply `patch` (object, or function of the current meta) under the job lock, but only
 * when the current status is in `from` (any status when omitted). Returns the new meta,
 * or null when the transition was not allowed.
 */
export function updateJob(root, id, patch, { from = null } = {}) {
  const paths = jobPaths(root, id);
  return withLock(paths.lock, () => {
    const cur = readJson(paths.meta, null);
    if (!cur) return null;
    if (from && !from.includes(cur.status)) return null;
    const p = typeof patch === "function" ? patch(cur) : patch;
    if (!p) return null;
    const next = { ...cur, ...p, updatedAt: new Date().toISOString() };
    writeJson(paths.meta, next);
    return next;
  });
}

/** queued → running for exactly one owner, recording the initial heartbeat atomically. */
export function claimJob(root, id, owner) {
  return updateJob(root, id, () => {
    beat(root, id);
    return { status: "running", startedAt: new Date().toISOString(), owner };
  }, { from: ["queued"] });
}

/** Finish a job the caller owns; a job already cancelled (or claimed by another owner) is left alone. */
export function finishJob(root, id, ownerNonce, patch) {
  return updateJob(root, id, (cur) => {
    if (!cur.owner || cur.owner.nonce !== ownerNonce) return null;
    if (cur.status === "cancelled" || cur.cancelRequested) return { ...patch, status: "cancelled", endedAt: new Date().toISOString() };
    return { ...patch, endedAt: new Date().toISOString() };
  }, { from: ["running", "failed"] });
}

export function beat(root, id) {
  const { heartbeat } = jobPaths(root, id);
  const now = new Date();
  try { utimesSync(heartbeat, now, now); } catch { try { writeFileSync(heartbeat, ""); } catch {} }
}

export function heartbeatAge(root, id) {
  try { return Date.now() - statSync(jobPaths(root, id).heartbeat).mtimeMs; } catch { return Infinity; }
}

function isStaleRunning(root, cur, now = Date.now()) {
  const hb = heartbeatAge(root, cur.id);
  if (Number.isFinite(hb)) return hb > STALE_MS;
  const started = Date.parse(cur.startedAt || cur.createdAt);
  return Number.isFinite(started) ? now - started > STALE_MS : true;
}

export function cancelRequested(root, id) {
  return existsSync(jobPaths(root, id).cancel);
}

/**
 * Ask for a job to stop. A queued job is cancelled at once; a running job is flagged and
 * its owner stops agy and records the cancellation; a running job whose owner is gone is
 * marked cancelled directly. Returns the resulting meta or null.
 */
export function requestCancel(root, id) {
  const paths = jobPaths(root, id);
  return updateJob(root, id, (cur) => {
    if (TERMINAL.has(cur.status)) return null;
    writeFileSync(paths.cancel, new Date().toISOString());
    if (cur.status === "queued") return { status: "cancelled", endedAt: new Date().toISOString(), summary: "cancelled before it started" };
    if (isStaleRunning(root, cur)) return { status: "cancelled", endedAt: new Date().toISOString(), summary: "cancelled; its process had already exited" };
    return { cancelRequested: true };
  });
}

/** Mark active jobs whose owner is gone (or that never started) as failed. */
export function reconcile(root, job, now = Date.now()) {
  if (!job || !ACTIVE.has(job.status)) return job;
  if (job.status === "running") {
    const updated = updateJob(root, job.id, (cur) => {
      if (!isStaleRunning(root, cur, now)) return null;
      return { status: "failed", endedAt: new Date(now).toISOString(), summary: "the process running this job ended without recording a result (stopped with its Claude Code task, or crashed)" };
    }, { from: ["running"] });
    return updated || readJob(root, job.id);
  }
  if (job.status === "queued") {
    const updated = updateJob(root, job.id, (cur) => {
      if (now - Date.parse(cur.createdAt) <= STALE_MS || heartbeatAge(root, cur.id) <= STALE_MS) return null;
      return { status: "failed", endedAt: new Date(now).toISOString(), summary: "the job never started" };
    }, { from: ["queued"] });
    return updated || readJob(root, job.id);
  }
  return job;
}

export function appendLog(root, id, line) {
  try { appendFileSync(jobPaths(root, id).log, `[${new Date().toISOString()}] ${line}\n`, { encoding: "utf8", mode: 0o600 }); } catch {}
}

/** Jobs of one workspace, newest first. */
export function listJobs(root) {
  const dir = workspaceJobsDir(root);
  if (!existsSync(dir)) return [];
  const jobs = [];
  for (const id of readdirSync(dir)) {
    if (!JOB_ID_RE.test(id)) continue;
    const m = readJson(join(dir, id, "meta.json"), null);
    if (m) jobs.push(m);
  }
  return jobs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/** Jobs of every workspace. */
export function listAllJobs() {
  const base = jobsRoot();
  if (!existsSync(base)) return [];
  const all = [];
  for (const ws of readdirSync(base)) {
    let ids = [];
    try { ids = readdirSync(join(base, ws)); } catch { continue; }
    for (const id of ids) {
      if (!JOB_ID_RE.test(id)) continue;
      const m = readJson(join(base, ws, id, "meta.json"), null);
      if (m) all.push(m);
    }
  }
  return all;
}

export function isActive(job) {
  return Boolean(job && ACTIVE.has(job.status));
}

/** Keep the newest KEEP_JOBS finished records of a workspace; active jobs are never removed or counted against the cap. */
export function pruneJobs(root, keep = KEEP_JOBS) {
  let kept = 0;
  for (const j of listJobs(root)) {
    if (isActive(j)) continue;
    if (kept < keep) { kept++; continue; }
    try { rmSync(jobPaths(root, j.id).dir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * The newest finished job of this workspace with a conversation that still exists. With a
 * Claude Code session, only that session's jobs count, so one session never continues
 * another session's conversation by accident.
 */
export function latestConversationJob(root, { claudeSession = null, exclude = null } = {}) {
  const usable = listJobs(root).filter((j) => j.conversationId && !isActive(j) && !j.conversationDeleted && (!exclude || !exclude(j)));
  return (claudeSession ? usable.find((j) => j.claudeSession === claudeSession) : usable[0]) || null;
}

/** Flag every job record that used one of these conversations as deleted. */
export function markConversationsDeleted(ids) {
  const set = new Set(ids);
  for (const j of listAllJobs()) {
    if (j.conversationId && set.has(j.conversationId) && j.workspace) {
      try { updateJob(j.workspace, j.id, { conversationDeleted: true }); } catch {}
    }
  }
}
