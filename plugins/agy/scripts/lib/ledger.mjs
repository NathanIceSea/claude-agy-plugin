// The conversation ledger: the agy conversations this plugin created and is still
// responsible for cleaning up. Only conversations a plugin run opened are recorded:
// never a handoff (it belongs to the user) and never an external conversation continued
// with --resume. An entry leaves the ledger when the conversation is deleted, released
// (control handed to the user), or found missing from a recognized agy list.
import { join } from "node:path";
import { dataDir, ensureDir, readJson, writeJson } from "./paths.mjs";
import { withLock } from "./jobs.mjs";

const VERSION = 1;
/** agy's modification time this much after the plugin's last use means someone continued it elsewhere. */
export const OUTSIDE_MARGIN_MS = 3 * 60 * 1000;

function file() { return join(dataDir(), "conversations.json"); }
function lockDir() { return join(dataDir(), "conversations.lock"); }

function load() {
  const data = readJson(file(), null);
  return data && data.version === VERSION && data.conversations ? data : { version: VERSION, conversations: {} };
}

function mutate(fn) {
  ensureDir(dataDir());
  return withLock(lockDir(), () => {
    const data = load();
    const out = fn(data);
    writeJson(file(), data);
    return out;
  });
}

/** Record a conversation a plugin run just created. */
export function track({ id, workspace, claudeSession = null, kind, preview = "", jobId = null, at = new Date().toISOString() }) {
  return mutate((d) => {
    if (d.conversations[id]) return d.conversations[id];
    d.conversations[id] = { id, workspace, claudeSession, kind, preview: String(preview).replace(/\s+/g, " ").trim().slice(0, 120), createdAt: at, lastUsedAt: at, jobIds: jobId ? [jobId] : [] };
    return d.conversations[id];
  });
}

/** Note another plugin run on a tracked conversation; untracked ids are ignored. */
export function touch(id, { jobId = null, at = new Date().toISOString() } = {}) {
  return mutate((d) => {
    const c = d.conversations[id];
    if (!c) return null;
    c.lastUsedAt = at;
    if (jobId && !c.jobIds.includes(jobId)) c.jobIds.push(jobId);
    return c;
  });
}

export function isTracked(id) {
  return Boolean(load().conversations[id]);
}

export function get(id) {
  return load().conversations[id] || null;
}

/** Remove entries (after deletion, release, or when agy no longer has them). */
export function remove(ids) {
  const set = new Set(ids);
  return mutate((d) => {
    let n = 0;
    for (const id of set) if (d.conversations[id]) { delete d.conversations[id]; n++; }
    return n;
  });
}

/** Entries, optionally filtered, newest use first. */
export function list({ workspace = null, claudeSession = null } = {}) {
  return Object.values(load().conversations)
    .filter((c) => (!workspace || c.workspace === workspace) && (!claudeSession || c.claudeSession === claudeSession))
    .sort((a, b) => String(b.lastUsedAt).localeCompare(String(a.lastUsedAt)));
}

/**
 * Resolve user-typed ids (full or a unique prefix of at least 6 characters) against the
 * ledger. Returns { ids, errors }.
 */
export function resolveIds(inputs) {
  const all = Object.keys(load().conversations);
  const ids = [];
  const errors = [];
  for (const raw of inputs) {
    const p = String(raw).toLowerCase();
    if (p.length < 6) { errors.push(`"${raw}" is too short; give at least 6 characters of the id`); continue; }
    const hits = all.filter((id) => id.startsWith(p));
    if (hits.length === 1) ids.push(hits[0]);
    else if (!hits.length) errors.push(`no tracked conversation starts with "${raw}"`);
    else errors.push(`"${raw}" matches ${hits.length} conversations; give more of the id`);
  }
  return { ids: [...new Set(ids)], errors };
}

/**
 * Combine ledger entries with agy's own list (the result of listAgyConversations). Only a
 * recognized list (ok) says anything about agy: an entry missing from it is gone, and a
 * row with a readable modification time gives the conversation's last activity
 * (activityKnown). Otherwise the plugin's own times are used and nothing is marked
 * missing. Entries created concurrently around or after `queriedAt` are never marked missing.
 */
export function annotate(entries, agyList, { queriedAt = null } = {}) {
  const map = agyList?.ok ? agyList.map : null;
  return entries.map((c) => {
    const a = map ? map.get(c.id) : undefined;
    const pluginAt = Date.parse(c.lastUsedAt);
    const createdAt = Date.parse(c.createdAt);
    const tooNew = queriedAt != null && Number.isFinite(createdAt) && createdAt >= queriedAt - 5000;
    const agyAt = a && Number.isFinite(a.modifiedAt) ? a.modifiedAt : null;
    return {
      ...c,
      missing: Boolean(map) && !a && !tooNew,
      size: a ? a.size : null,
      lastActiveAt: agyAt != null ? Math.max(agyAt, pluginAt) : pluginAt,
      activeSource: agyAt != null ? "agy" : "plugin",
      activityKnown: agyAt != null,
      continuedOutside: agyAt != null && agyAt > pluginAt + OUTSIDE_MARGIN_MS,
    };
  });
}

/**
 * Drop entries agy no longer has; re-verifies under the ledger lock that an entry was not
 * created or touched concurrently after `queriedAt`. Returns how many were dropped.
 */
export function reconcileMissing(annotated, { queriedAt = null } = {}) {
  const gone = annotated.filter((c) => c.missing).map((c) => c.id);
  if (!gone.length) return 0;
  const set = new Set(gone);
  return mutate((d) => {
    let n = 0;
    for (const id of set) {
      const c = d.conversations[id];
      if (!c) continue;
      if (queriedAt != null && Date.parse(c.lastUsedAt) >= queriedAt - 5000) continue;
      delete d.conversations[id];
      n++;
    }
    return n;
  });
}

// Pending deletions: a preview stores the exact ids and their observed activity/size
// snapshots under the ledger lock; confirmation consumes the token atomically and
// re-checks each conversation before deleting.
const PENDING_TTL_MS = 30 * 60 * 1000;
function pendingFile() { return join(dataDir(), "pending-clean.json"); }

export function savePending(items, scope) {
  ensureDir(dataDir());
  const normalized = items.map((x) => ({ id: x.id, lastActiveAt: x.lastActiveAt ?? null, size: x.size ?? null, activityKnown: Boolean(x.activityKnown) }));
  return withLock(lockDir(), () => {
    const token = Math.random().toString(36).slice(2, 8);
    writeJson(pendingFile(), { token, items: normalized, scope, createdAt: new Date().toISOString() });
    return token;
  });
}

export function takePending(token, now = Date.now()) {
  ensureDir(dataDir());
  return withLock(lockDir(), () => {
    const p = readJson(pendingFile(), null);
    if (!p || p.token !== token) throw new Error("Unknown or outdated confirmation token. Run the preview again.");
    if (now - Date.parse(p.createdAt) > PENDING_TTL_MS) throw new Error("The confirmation token has expired. Run the preview again.");
    writeJson(pendingFile(), { token: null, items: [], scope: null, createdAt: p.createdAt });
    const items = Array.isArray(p.items) ? p.items : [];
    return { ...p, items, ids: items.map((x) => x.id) };
  });
}
