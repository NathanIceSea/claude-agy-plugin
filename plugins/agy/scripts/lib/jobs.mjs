// Job records: one directory per run under <data>/jobs/<workspace-key>/<job-id>/, holding
// meta.json, the run spec, the generated settings, a progress log and the final output.
import { appendFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { dataDir, ensureDir, readJson, workspaceKey, writeJson } from "./paths.mjs";

export const JOB_ID_RE = /^\d{8}-\d{6}-[a-z0-9]{4}$/;
export const KEEP_JOBS = 50;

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

export function jobPaths(root, id) {
  const dir = join(workspaceJobsDir(root), id);
  return {
    dir,
    meta: join(dir, "meta.json"),
    spec: join(dir, "spec.json"),
    settings: join(dir, "settings.json"),
    log: join(dir, "progress.log"),
    out: join(dir, "output.md"),
    transcriptDir: join(dir, "transcript"),
  };
}

export function createJob(root, meta) {
  const paths = jobPaths(root, meta.id);
  ensureDir(paths.dir);
  writeJson(paths.meta, { ...meta, workspace: root, createdAt: meta.createdAt || new Date().toISOString() });
  return paths;
}

export function readJob(root, id) {
  if (!JOB_ID_RE.test(String(id))) return null;
  return readJson(jobPaths(root, id).meta, null);
}

export function updateJob(root, id, patch) {
  const paths = jobPaths(root, id);
  const cur = readJson(paths.meta, {}) || {};
  const next = { ...cur, ...patch, updatedAt: new Date().toISOString() };
  writeJson(paths.meta, next);
  return next;
}

export function appendLog(root, id, line) {
  try { appendFileSync(jobPaths(root, id).log, `[${new Date().toISOString()}] ${line}\n`, "utf8"); } catch {}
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

/** Jobs of every workspace (for conversation cleanup). */
export function listAllJobs() {
  const base = jobsRoot();
  if (!existsSync(base)) return [];
  const all = [];
  for (const ws of readdirSync(base)) {
    const wsDir = join(base, ws);
    let ids = [];
    try { ids = readdirSync(wsDir); } catch { continue; }
    for (const id of ids) {
      if (!JOB_ID_RE.test(id)) continue;
      const m = readJson(join(wsDir, id, "meta.json"), null);
      if (m) all.push({ ...m, _metaPath: join(wsDir, id, "meta.json") });
    }
  }
  return all;
}

export function isActive(job) {
  return job && (job.status === "queued" || job.status === "running");
}

/** Keep the newest KEEP_JOBS records of a workspace; active jobs are never removed. */
export function pruneJobs(root, keep = KEEP_JOBS) {
  const jobs = listJobs(root);
  let kept = 0;
  for (const j of jobs) {
    if (isActive(j) || kept < keep) { kept++; continue; }
    try { rmSync(jobPaths(root, j.id).dir, { recursive: true, force: true }); } catch {}
  }
}

/** The newest job of this workspace that has a conversation to resume. */
export function latestConversationJob(root, { kinds = null } = {}) {
  return listJobs(root).find((j) => j.conversationId && !isActive(j) && (!kinds || kinds.includes(j.kind))) || null;
}
